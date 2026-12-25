import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-proxyfwd-'))
let upstream, server, base, seen

before(async () => {
  upstream = http.createServer((req, res) => {
    seen = req.headers
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{}')
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))

  const { startServer } = await import(new URL('../index.js', import.meta.url))
  server = await startServer({
    configDir: tmp,
    host: '127.0.0.1',
    port: 0,
    nicConfig: { configured: true, api: { mode: 'tcp' } },
    apiRemoteUrl: `http://127.0.0.1:${upstream.address().port}`,
  })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await Promise.all(
    [server, upstream].filter(Boolean).map((s) => new Promise((r) => s.close(r))),
  )
  fs.rmSync(tmp, { recursive: true, force: true })
})

test("tells the API the client's address, not the one the client claims", async () => {
  await fetch(`${base}/api/session`, { headers: { 'X-Forwarded-For': '192.0.2.66' } })
  assert.equal(seen['x-forwarded-for'], '127.0.0.1')
})
