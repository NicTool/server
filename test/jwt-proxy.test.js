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
import http from 'node:http'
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
let User, admin, remote, remoteBase, apiListener

const dbPassword = 'not-for-everyone'

before(async () => {
  if (skip) return

  process.env.NICTOOL_DATA_STORE = 'toml'
  process.env.NICTOOL_DATA_STORE_PATH = store
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  process.chdir(apiDir) // the API loads config from ./conf.d relative to cwd

  const { default: Group } = await import('@nictool/api/lib/group/index.js')
  User = (await import('@nictool/api/lib/user/index.js')).default
  const groupCase = JSON.parse(
    fs.readFileSync(path.join(apiDir, 'routes/test/group.json')),
  )
  const userCase = JSON.parse(fs.readFileSync(path.join(apiDir, 'routes/test/user.json')))
  await Group.create(groupCase)
  await User.create(userCase)
  admin = { ...userCase, id: userCase.id + 1, username: 'nt-admin', is_admin: true }
  await User.create(admin)
  gid = groupCase.id
  login = {
    username: `${userCase.username}@${groupCase.name}`,
    password: userCase.password,
  }

  const { init: initAPI } = await import('@nictool/api/routes/index.js')
  const apiServer = await initAPI()

  fs.mkdirSync(path.join(tmp, 'etc'), { recursive: true })
  fs.writeFileSync(
    path.join(tmp, 'etc', 'api.json'),
    JSON.stringify({ store: { type: 'mysql', user: 'nt', password: dbPassword } }),
  )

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

  // A third reaches the same API by URL, as tcp and remote modes do.
  apiListener = http.createServer(async (req, res) => {
    const { method, url, headers } = req
    const result = await apiServer.inject({ method, url, headers })
    res.writeHead(result.statusCode, { 'Content-Type': 'application/json' })
    res.end(result.payload)
  })
  await new Promise((resolve) => apiListener.listen(0, '127.0.0.1', resolve))
  remote = await startServer({
    configDir: tmp,
    tls,
    host: '127.0.0.1',
    port: 0,
    nicConfig: { configured: true, api: { mode: 'tcp' }, zone: { ttl: 4242 } },
    apiRemoteUrl: `http://127.0.0.1:${apiListener.address().port}`,
  })
  remoteBase = `https://127.0.0.1:${remote.address().port}`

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
  if (remote) await new Promise((r) => remote.close(r))
  if (apiListener) await new Promise((r) => apiListener.close(r))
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

const configuratorRoutes = [
  ['/nt/config', 'POST'],
  ['/nt/config?x', 'GET'],
  ['/nt/api-config', 'GET'],
  ['/nt/api-config', 'POST'],
  ['/nt/check-path?path=/tmp', 'GET'],
  ['/nt/check-dsn?dsn=mysql://x/y', 'GET'],
  ['/nt/detect-schema?dsn=mysql://x/y', 'GET'],
  ['/nt/init-schema', 'POST'],
  ['/nt/service', 'POST'],
]

function ntRequest(origin, ep, method = 'GET', bearer) {
  return fetch(`${origin}${ep}`, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body: method === 'POST' ? '{}' : undefined,
  })
}

test('a configured server closes the configurator to strangers', { skip }, async () => {
  for (const [ep, method] of [['/nt/config', 'GET'], ...configuratorRoutes]) {
    const res = await ntRequest(base, ep, method)
    assert.equal(res.status, 401, `${method} ${ep} should be 401, got ${res.status}`)
  }
})

test('a configured server closes the configurator to non-admins', { skip }, async () => {
  for (const origin of [base, remoteBase]) {
    for (const [ep, method] of configuratorRoutes) {
      const res = await ntRequest(origin, ep, method, token)
      assert.equal(res.status, 403, `${method} ${ep} should be 403, got ${res.status}`)
    }
  }
})

test('GET /nt/config gives a non-admin only what the UI reads', { skip }, async () => {
  const res = await ntRequest(remoteBase, '/nt/config', 'GET', token)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { zone: { ttl: 4242 }, store: { type: 'mysql' } })
})

test('an admin reaches the configurator, until demoted', { skip }, async () => {
  const adminToken = await adminLogin()

  for (const origin of [base, remoteBase]) {
    const res = await ntRequest(origin, '/nt/config', 'GET', adminToken)
    assert.equal(res.status, 200)
    assert.equal((await res.json()).store.password, dbPassword)
    assert.equal(
      (await ntRequest(origin, '/nt/api-config', 'GET', adminToken)).status,
      200,
    )
  }

  await User.put({ id: admin.id, is_admin: false })
  assert.equal((await ntRequest(base, '/nt/api-config', 'GET', adminToken)).status, 403)
})

async function adminLogin() {
  const username = login.username.replace(/^[^@]+/, admin.username)
  const res = await fetch(`${base}/api/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username, password: admin.password }),
  })
  return (await res.json()).session.token
}

test('setup can download api.json before anything is saved', { skip }, async () => {
  const post = (body) =>
    fetch(`${unconfiguredBase}/nt/api-config`, { method: 'POST', body })

  const store = { type: 'mysql', host: 'db.example.com', password: 'pw' }
  const res = await post(JSON.stringify({ store: { ...store, path: '/unused' } }))
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-disposition'), /filename="api\.json"/)
  assert.deepEqual(await res.json(), { store })

  for (const bad of ['{', 'null', '{}', '{"store":{"type":"json"}}'])
    assert.equal((await post(bad)).status, 400, bad)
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
