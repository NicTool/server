import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

import { startServer } from '../index.js'
import { apiCaKeyPath, issueApiCertificate, subjectAltName } from '../lib/api-tls.js'
import { apiCaPath } from '../lib/remote-api.js'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-api-cert-'))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

let skip = false
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' })
} catch {
  skip = 'openssl not available'
}

const configDirFor = (name) => path.join(tmp, name)
const x509 = (pem) => new crypto.X509Certificate(pem)

describe('subjectAltName', () => {
  it('names a host name or an IP address', () => {
    assert.equal(subjectAltName('api.example.com'), 'DNS:api.example.com')
    assert.equal(subjectAltName('api'), 'DNS:api')
    assert.equal(subjectAltName('192.0.2.7'), 'IP:192.0.2.7')
    assert.equal(subjectAltName('2001:db8::7'), 'IP:2001:db8::7')
  })

  it('refuses anything else, as it goes into an openssl config', () => {
    for (const host of [
      '',
      'a b',
      'a,DNS:evil',
      'x\nCN=evil',
      '-api',
      'a..b',
      'a_b',
      undefined,
    ]) {
      assert.equal(subjectAltName(host), null, JSON.stringify(host))
    }
  })
})

describe('issueApiCertificate', { skip }, () => {
  it('creates a CA once, and signs certificates for the API host with it', async () => {
    const configDir = configDirFor('issue')
    const first = await issueApiCertificate(configDir, 'api.example.com')
    const caPem = fs.readFileSync(apiCaPath(configDir), 'utf8')
    const second = await issueApiCertificate(configDir, '192.0.2.7')

    assert.equal(fs.readFileSync(apiCaPath(configDir), 'utf8'), caPem)
    // Windows has no Unix file modes to check
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(apiCaKeyPath(configDir)).mode & 0o777, 0o600)
    }
    const ca = x509(caPem)
    assert.equal(ca.ca, true)
    for (const [issued, check] of [
      [first, (cert) => cert.checkHost('api.example.com')],
      [second, (cert) => cert.checkIP('192.0.2.7')],
    ]) {
      const cert = x509(issued.cert)
      assert.equal(cert.ca, false)
      assert.ok(cert.verify(ca.publicKey))
      assert.ok(check(cert))
      assert.ok(crypto.createPrivateKey(issued.key))
    }
  })

  it("leaves an operator's own CA alone", async () => {
    const configDir = configDirFor('operator')
    fs.mkdirSync(path.dirname(apiCaPath(configDir)), { recursive: true })
    fs.writeFileSync(apiCaPath(configDir), 'OPERATOR CA')

    assert.equal(await issueApiCertificate(configDir, 'api.example.com'), null)
    assert.equal(fs.readFileSync(apiCaPath(configDir), 'utf8'), 'OPERATOR CA')
    assert.equal(fs.existsSync(apiCaKeyPath(configDir)), false)
  })

  it('creates one CA when first called twice at once', async () => {
    const configDir = configDirFor('race')
    const both = await Promise.all([
      issueApiCertificate(configDir, 'a.example.com'),
      issueApiCertificate(configDir, 'b.example.com'),
    ])
    const ca = x509(fs.readFileSync(apiCaPath(configDir)))
    for (const { cert } of both) assert.ok(x509(cert).verify(ca.publicKey))
  })
})

describe('the downloaded api.json', { skip }, () => {
  const servers = []
  after(async () => {
    for (const server of servers) await new Promise((r) => server.close(r))
  })

  async function configurator(configDir) {
    const server = await startServer({ configDir, host: '127.0.0.1', port: 0 })
    servers.push(server)
    return (api) =>
      fetch(`http://127.0.0.1:${server.address().port}/nt/api-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store: { type: 'json', path: '/var/lib/nictool' }, api }),
      })
  }

  it('lets the server reach the API over a verified connection', async () => {
    const configDir = configDirFor('chain')
    const download = await configurator(configDir)

    // a port for the API, known before the download names it
    const api = https.createServer()
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))
    servers.push(api)
    const { port } = api.address()
    // 127.0.0.1 would otherwise be reached over http
    const remote = { mode: 'remote', scheme: 'https', host: '127.0.0.1', port }

    const res = await download(remote)
    assert.equal(res.status, 200)
    const dropIn = await res.json()
    assert.equal(dropIn.http.port, port)
    assert.equal(dropIn.http.host, '0.0.0.0')
    assert.ok(dropIn.http.tls.key && dropIn.http.tls.cert)

    api.setSecureContext(dropIn.http.tls)
    api.on('request', (req, reply) => reply.end(JSON.stringify({ zone: [] })))

    const server = await startServer({
      configDir,
      host: '127.0.0.1',
      port: 0,
      nicConfig: { configured: true, api: remote },
      apiRemoteUrl: `https://127.0.0.1:${port}`,
    })
    servers.push(server)
    const zones = await fetch(`http://127.0.0.1:${server.address().port}/api/zone`, {
      headers: { Authorization: 'Bearer token' },
    })
    assert.equal(zones.status, 200)
    assert.deepEqual(await zones.json(), { zone: [] })
  })

  it('carries no certificate for an API reached over http', async () => {
    const download = await configurator(configDirFor('local'))
    const dropIn = await (
      await download({ mode: 'remote', host: 'localhost', port: 3000 })
    ).json()
    assert.deepEqual(dropIn.http, { port: 3000 })
  })

  it("keeps the API on localhost when the operator's CA signs its certificate", async () => {
    const configDir = configDirFor('operator-drop-in')
    fs.mkdirSync(path.dirname(apiCaPath(configDir)), { recursive: true })
    fs.writeFileSync(apiCaPath(configDir), 'OPERATOR CA')
    const download = await configurator(configDir)
    const res = await download({ mode: 'remote', host: 'api.example.com', port: 3443 })
    assert.equal(res.status, 200)
    assert.deepEqual((await res.json()).http, { port: 3443 })
  })

  it('refuses a host that is neither a name nor an IP address', async () => {
    const download = await configurator(configDirFor('bad-host'))
    const res = await download({ mode: 'remote', host: 'a,DNS:evil.example', port: 3443 })
    assert.equal(res.status, 400)
  })
})
