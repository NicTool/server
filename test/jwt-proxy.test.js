// Exercises real JWT validation end-to-end through the server's /api proxy:
// mint a token via POST /api/session, then call the authenticated table
// endpoints with that Bearer token. Regression guard for the class of 401s
// where the proxy fails to forward the Authorization header or the in-process
// API rejects an otherwise-valid token.
//
// Runs the real Hapi API (toml store) behind the real startServer() proxy over
// TLS. node --test executes each file in its own process, so the chdir/env this
// test needs stay isolated from the jsdom component tests.
import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const apiDir = fileURLToPath(
  new URL('./', import.meta.resolve('@nictool/api/package.json')),
)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-jwt-'))
const store = path.join(tmp, 'store')
fs.mkdirSync(store)

// Self-signed cert for 127.0.0.1; skip the whole suite if openssl is unavailable.
let tls = null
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
  tls = {
    cert: fs.readFileSync(path.join(tmp, 'cert.pem'), 'utf8'),
    key: fs.readFileSync(path.join(tmp, 'key.pem'), 'utf8'),
  }
} catch {
  tls = null
}
const skip = tls ? false : 'openssl not available to generate a test cert'

let server, base, token, login, gid, unconfigured, unconfiguredBase

before(async () => {
  if (skip) return

  process.env.NICTOOL_DATA_STORE = 'toml'
  process.env.NICTOOL_DATA_STORE_PATH = store
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  process.chdir(apiDir) // the API loads config from ./conf.d relative to cwd

  const { default: Group } = await import('@nictool/api/lib/group/index.js')
  const { default: User } = await import('@nictool/api/lib/user/index.js')
  const groupCase = JSON.parse(
    fs.readFileSync(path.join(apiDir, 'routes/test/group.json')),
  )
  const userCase = JSON.parse(fs.readFileSync(path.join(apiDir, 'routes/test/user.json')))
  await Group.create(groupCase)
  await User.create(userCase)
  gid = groupCase.id
  login = {
    username: `${userCase.username}@${groupCase.name}`,
    password: userCase.password,
  }

  const { init: initAPI } = await import('@nictool/api/routes/index.js')
  const apiServer = await initAPI()

  const { startServer } = await import(new URL('../index.js', import.meta.url))
  server = await startServer({
    configDir: tmp,
    tls,
    host: '127.0.0.1',
    port: 0,
    nicConfig: { configured: true, api: { mode: 'local' } },
    apiServer,
  })
  base = `https://127.0.0.1:${server.address().port}`

  // A second server standing where a fresh install stands: nothing configured,
  // no API, nobody who could hold a token.
  unconfigured = await startServer({
    configDir: tmp,
    tls,
    host: '127.0.0.1',
    port: 0,
    nicConfig: null,
  })
  unconfiguredBase = `https://127.0.0.1:${unconfigured.address().port}`
})

after(async () => {
  if (server) await new Promise((r) => server.close(r))
  if (unconfigured) await new Promise((r) => unconfigured.close(r))
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('POST /api/session mints a token that fits in a cookie', { skip }, async () => {
  const res = await fetch(`${base}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(login),
  })
  assert.equal(res.statusCode ?? res.status, 200)
  const body = await res.json()
  token = body?.session?.token
  assert.ok(token, 'session response includes a token')
  assert.ok(
    token.length < 4000,
    `token (${token.length} chars) must fit under the ~4KB cookie limit`,
  )
})

test('authenticated table endpoints accept the Bearer token', { skip }, async () => {
  for (const ep of [
    `/api/zone?gid=${gid}`,
    `/api/nameserver?gid=${gid}`,
    `/api/user?gid=${gid}`,
    `/api/group/${gid}`,
  ]) {
    const res = await fetch(`${base}${ep}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    })
    assert.equal(
      res.status,
      200,
      `${ep} should be 200 with a valid token, got ${res.status}`,
    )
  }
})

test('the proxy enforces auth (no token -> 401)', { skip }, async () => {
  const res = await fetch(`${base}/api/zone?gid=${gid}`, {
    headers: { Accept: 'application/json' },
  })
  assert.equal(res.status, 401)
})

// The dependency order: setup writes the config that auth depends on, so the
// configurator has to answer a stranger — until there is somebody to log in as.
test('an unconfigured server leaves the configurator open', { skip }, async () => {
  for (const ep of ['/nt/config', '/nt/service', '/nt/status']) {
    const res = await fetch(`${unconfiguredBase}${ep}`, {
      headers: { Accept: 'application/json' },
    })
    assert.equal(res.status, 200, `${ep} must answer during setup, got ${res.status}`)
  }
})

test('a configured server closes the configurator to strangers', { skip }, async () => {
  for (const [ep, method] of [
    ['/nt/config', 'GET'],
    ['/nt/config', 'POST'],
    ['/nt/api-config', 'GET'],
    ['/nt/check-path?path=/tmp', 'GET'],
    ['/nt/check-dsn?dsn=mysql://x/y', 'GET'],
    ['/nt/detect-schema?dsn=mysql://x/y', 'GET'],
    ['/nt/init-schema', 'POST'],
    ['/nt/service', 'POST'],
  ]) {
    const res = await fetch(`${base}${ep}`, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: method === 'POST' ? '{}' : undefined,
    })
    assert.equal(res.status, 401, `${method} ${ep} should be 401, got ${res.status}`)
  }

  const authed = await fetch(`${base}/nt/config`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  })
  assert.equal(authed.status, 200, 'a logged-in operator still reaches it')
})

// The save flips `configured` and the page then polls this to learn whether the
// API came up. Gating it would fail every first-run install at the last step.
test('GET /nt/service stays open so setup can finish', { skip }, async () => {
  const res = await fetch(`${base}/nt/service`, {
    headers: { Accept: 'application/json' },
  })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(typeof body.api?.running, 'boolean')
})

// Nameserver state names hosts, ports and the paths in a failure message. The
// server has no sessions of its own, so it asks the API to judge the token.
test('/nt/nameservers/status is gated on the same token', { skip }, async () => {
  const anonymous = await fetch(`${base}/nt/nameservers/status`, {
    headers: { Accept: 'application/json' },
  })
  assert.equal(anonymous.status, 401)

  const forged = await fetch(`${base}/nt/nameservers/status`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}x` },
  })
  assert.equal(forged.status, 401, 'a tampered token is not enough')

  const authed = await fetch(`${base}/nt/nameservers/status`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  })
  assert.equal(authed.status, 200)
  const body = await authed.json()
  assert.deepEqual(body, { nameservers: [], failures: [] })
})

test(
  '/nt/status withholds nameserver detail from anonymous callers',
  { skip },
  async () => {
    const res = await fetch(`${base}/nt/status`, {
      headers: { Accept: 'application/json' },
    })
    assert.equal(res.status, 200, 'still answers, so a probe can see it is up')
    const body = await res.json()
    assert.deepEqual(body.nameservers, [])
    assert.deepEqual(body.failures, [])
    assert.deepEqual(body.counts, { nameservers: 0, failures: 0 })
  },
)

test(
  'static assets revalidate so a rebuilt bundle is never stale',
  { skip },
  async () => {
    const page = await fetch(`${base}/`, { headers: { Accept: 'text/html' } })
    assert.equal(page.headers.get('cache-control'), 'no-cache')

    const asset = await fetch(`${base}/dist/app.js`)
    if (asset.status !== 200) return // bundle not built in this environment
    const etag = asset.headers.get('etag')
    assert.ok(etag, 'built asset carries an ETag')
    assert.equal(asset.headers.get('cache-control'), 'no-cache')

    const revalidated = await fetch(`${base}/dist/app.js`, {
      headers: { 'If-None-Match': etag },
    })
    assert.equal(revalidated.status, 304)
  },
)
