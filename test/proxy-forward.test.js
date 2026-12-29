import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-proxyfwd-'))
let upstream, server, base, seen, inProcess, inProcessBase
let upstreamStatus = 200
const changes = []
const supervisor = { notifyZoneChanged: (detail) => changes.push(detail) }
let reloads = 0
const apiServer = {
  inject: async ({ payload }) => ({
    statusCode: upstreamStatus,
    headers: { 'content-type': 'application/json' },
    rawPayload: Buffer.from(JSON.stringify({ length: payload?.length ?? 0 })),
  }),
}

before(async () => {
  upstream = http.createServer((req, res) => {
    seen = req.headers
    req.resume()
    req.on('end', () => {
      res.writeHead(upstreamStatus, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))

  const { startServer } = await import(new URL('../index.js', import.meta.url))
  server = await startServer({
    configDir: tmp,
    host: '127.0.0.1',
    port: 0,
    nicConfig: { configured: true, api: { mode: 'tcp' } },
    apiRemoteUrl: `http://127.0.0.1:${upstream.address().port}`,
    supervisor,
    onNameserversChanged: () => reloads++,
  })
  base = `http://127.0.0.1:${server.address().port}`

  inProcess = await startServer({
    configDir: tmp,
    host: '127.0.0.1',
    port: 0,
    nicConfig: { configured: true, api: { mode: 'in_process' } },
    apiServer,
    supervisor,
    onNameserversChanged: () => reloads++,
  })
  inProcessBase = `http://127.0.0.1:${inProcess.address().port}`
})

after(async () => {
  await Promise.all(
    [server, inProcess, upstream]
      .filter(Boolean)
      .map((s) => new Promise((r) => s.close(r))),
  )
  fs.rmSync(tmp, { recursive: true, force: true })
})

test("tells the API the client's address, not the one the client claims", async () => {
  await fetch(`${base}/api/session`, { headers: { 'X-Forwarded-For': '192.0.2.66' } })
  assert.equal(seen['x-forwarded-for'], '127.0.0.1')
})

for (const [mode, at] of [
  ['remote', () => base],
  ['in-process', () => inProcessBase],
]) {
  test(`tells the nameservers of a zone write through the ${mode} API`, async () => {
    reloads = 0
    const call = (method, url, status = 200) => {
      upstreamStatus = status
      return fetch(`${at()}/api${url}`, {
        method,
        body: method === 'GET' ? undefined : '{}',
      })
    }
    changes.length = 0
    await call('GET', '/zone/1')
    await call('PUT', '/zone/1', 400)
    await call('POST', '/session')
    await call('POST', '/zone_record')
    await call('DELETE', '/zone/1?deleted=false')
    await call('PUT', '/nameserver/2')
    upstreamStatus = 200
    assert.deepEqual(
      changes.map(({ method, path }) => `${method} ${path}`),
      ['POST /zone_record', 'DELETE /zone/1?deleted=false'],
    )
    assert.equal(reloads, 1, 'the nameserver write restarts them')
  })
}

test('refuses a request body over 1 MiB to the in-process API', async () => {
  // Only the header is sent: the server answers before any body arrives, and a
  // client still uploading may see the closed socket instead of the 413.
  const res = await new Promise((resolve, reject) => {
    const req = http.request(`${inProcessBase}/api/zone`, {
      method: 'POST',
      headers: { 'Content-Length': 1024 * 1024 + 1 },
    })
    req.on('response', resolve)
    req.on('error', reject)
    req.flushHeaders()
  })
  res.resume()
  assert.equal(res.statusCode, 413)
  res.socket.destroy()

  const ok = await fetch(`${inProcessBase}/api/zone`, {
    method: 'POST',
    body: 'x'.repeat(1024 * 1024),
  })
  assert.deepEqual([ok.status, (await ok.json()).length], [200, 1024 * 1024])
})

test('refuses a chunked body once it passes 1 MiB', async () => {
  const chunk = Buffer.alloc(256 * 1024, 'x')
  const res = await new Promise((resolve, reject) => {
    const req = http.request(`${inProcessBase}/api/zone`, { method: 'POST' }, resolve)
    req.on('error', reject)
    for (let i = 0; i < 5; i++) req.write(chunk)
    req.end()
  })
  res.resume()
  assert.equal(res.statusCode, 413)
})

test('restarts the nameservers after a nameserver write', async () => {
  changes.length = 0
  reloads = 0
  for (const method of ['POST', 'PUT', 'DELETE']) {
    await fetch(`${inProcessBase}/api/nameserver/2`, { method, body: '{}' })
  }
  await fetch(`${inProcessBase}/api/nameserver/2`)
  assert.equal(reloads, 3)
  assert.deepEqual(changes, [], 'a restart reads every zone anyway')
})
