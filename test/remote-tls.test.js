// The server checks the certificate of a remote API, as /api requests carry
// logins and session tokens. Each server here has its own config dir, so each
// reads etc/tls/api-ca.pem afresh.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

import { startServer } from '../index.js'
import { apiCaPath } from '../lib/remote-api.js'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-remote-tls-'))

let cert = null
try {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      path.join(tmp, 'key.pem'),
      '-out',
      path.join(tmp, 'cert.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  )
  cert = fs.readFileSync(path.join(tmp, 'cert.pem'), 'utf8')
} catch {
  cert = null
}
const skip = cert ? false : 'openssl not available to generate a test cert'

const REPLIES = {
  '/zone': { zone: [] },
  '/session': { user: { id: 1 } },
}

let api
const servers = []

before(async () => {
  if (skip) return
  // a setting that would otherwise turn certificate checks off process-wide
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  api = https.createServer(
    { cert, key: fs.readFileSync(path.join(tmp, 'key.pem')) },
    (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(REPLIES[new URL(req.url, 'https://x').pathname] ?? {}))
    },
  )
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))
})

after(async () => {
  for (const server of servers) await new Promise((r) => server.close(r))
  if (api) await new Promise((r) => api.close(r))
  fs.rmSync(tmp, { recursive: true, force: true })
})

async function serverFor(name, { trust }) {
  const configDir = path.join(tmp, name)
  if (trust) {
    fs.mkdirSync(path.dirname(apiCaPath(configDir)), { recursive: true })
    fs.writeFileSync(apiCaPath(configDir), cert)
  }
  const { port } = api.address()
  const server = await startServer({
    configDir,
    host: '127.0.0.1',
    port: 0,
    nicConfig: { configured: true, api: { mode: 'remote', host: '127.0.0.1', port } },
    apiRemoteUrl: `https://127.0.0.1:${port}`,
  })
  servers.push(server)
  const base = `http://127.0.0.1:${server.address().port}`
  const headers = { Authorization: 'Bearer token', Accept: 'application/json' }
  return (url) => fetch(`${base}${url}`, { headers })
}

describe('remote API over https', { skip }, () => {
  it('is refused when its certificate is not trusted, and says how to trust it', async () => {
    const get = await serverFor('untrusted', { trust: false })

    const res = await get('/api/zone')
    assert.equal(res.status, 502)
    assert.match((await res.json()).error, /SELF_SIGNED.*etc\/tls\/api-ca\.pem/)

    const status = await get('/nt/nameservers/status')
    assert.equal(status.status, 401)
  })

  it('refuses a path that would name another host', async () => {
    const get = await serverFor('pinned', { trust: true })
    let hit = false
    const key = fs.readFileSync(path.join(tmp, 'key.pem'))
    const elsewhere = https.createServer({ cert, key }, (req, res) => {
      hit = true
      res.end('{}')
    })
    await new Promise((resolve) => elsewhere.listen(0, '127.0.0.1', resolve))
    try {
      for (const host of [
        `//127.0.0.1:${elsewhere.address().port}`,
        '/\\\\evil.example',
      ]) {
        assert.equal((await get(`/api${host}/zone`)).status, 400, host)
      }
      assert.equal(hit, false)
    } finally {
      await new Promise((r) => elsewhere.close(r))
    }
  })

  it('works with its CA in etc/tls/api-ca.pem', async () => {
    const get = await serverFor('trusted', { trust: true })

    const res = await get('/api/zone')
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { zone: [] })

    const status = await get('/nt/nameservers/status')
    assert.equal(status.status, 200)
  })
})
