import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-http-server-'))
let api
let server
let base

before(async () => {
  api = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ path: req.url }))
  })
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))

  const { startServer } = await import(new URL('../index.js', import.meta.url))
  server = await startServer({
    configDir: tmp,
    tls: null,
    host: 'localhost',
    bindHost: '127.0.0.1',
    port: 0,
    nicConfig: { configured: true, api: { mode: 'remote' } },
    apiRemoteUrl: `http://127.0.0.1:${api.address().port}`,
  })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve))
  if (api) await new Promise((resolve) => api.close(resolve))
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('serves plain HTTP on the requested bind address', async () => {
  assert.equal(server.address().address, '127.0.0.1')
  assert.equal((await fetch(`${base}/nt/service`)).status, 200)
})

test('proxies to a remote HTTP API', async () => {
  const response = await fetch(`${base}/api/documentation`)

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { path: '/documentation' })
})

test("passes the API docs' asset paths through as they are", async () => {
  for (const url of ['/documentation', '/swagger.json', '/swaggerui/swagger-ui.css']) {
    const response = await fetch(`${base}${url}`)
    assert.equal(response.status, 200, url)
    assert.deepEqual(await response.json(), { path: url })
  }
})

test('leaves other paths that start like them alone', async () => {
  for (const url of ['/doc', '/docs/x', '/documentationx', '/swaggerui']) {
    const response = await fetch(`${base}${url}`)
    assert.notDeepEqual(await response.json().catch(() => null), { path: url }, url)
  }
})

test('listens on every interface when given no bind address', async () => {
  const { startServer } = await import(new URL('../index.js', import.meta.url))
  const everywhere = await startServer({
    configDir: tmp,
    tls: null,
    host: 'localhost',
    bindHost: null,
    port: 0,
    nicConfig: { configured: true, api: { mode: 'remote' } },
  })
  try {
    assert.ok(['::', '0.0.0.0'].includes(everywhere.address().address))
  } finally {
    await new Promise((resolve) => everywhere.close(resolve))
  }
})

test('configurator refuses tcp port 0 and keeps the saved HTTPS port', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-http-save-'))
  const { startServer } = await import(new URL('../index.js', import.meta.url))
  const fresh = await startServer({
    configDir: dir,
    tls: null,
    host: 'localhost',
    bindHost: '127.0.0.1',
    port: 0,
    nicConfig: { http: { port: 8888 } },
  })
  const save = (api) =>
    fetch(`http://127.0.0.1:${fresh.address().port}/nt/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api,
        store: { type: 'json', path: path.join(dir, 'store') },
      }),
    })
  try {
    const refused = await save({ mode: 'tcp', port: 0 })
    assert.equal(refused.status, 400)
    assert.match((await refused.json()).error, /port/)

    assert.equal((await save({ mode: 'tcp', port: 3999 })).status, 200)
    const written = JSON.parse(
      fs.readFileSync(path.join(dir, 'etc', 'nictool.json'), 'utf8'),
    )
    assert.deepEqual(written.http, { port: 8888 })
    assert.equal(written.api.port, 3999)
  } finally {
    await new Promise((resolve) => fresh.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
