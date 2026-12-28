import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import mysql from 'mysql2/promise'

import { setupConnection, upgradeRefusal, withServerKey } from './mysql-setup.js'

const KEY = '-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----\n'
const store = { type: 'mysql', host: '127.0.0.1', port: 3306, user: 'nt', password: 'pw' }

function serve(t, { rows = [{ Value: KEY }], login = true, query } = {}) {
  const opened = []
  t.mock.method(mysql, 'createConnection', async (cfg) => {
    opened.push(cfg)
    if (!login)
      throw Object.assign(new Error('Access denied'), { code: 'ER_ACCESS_DENIED_ERROR' })
    return { query: query ?? (async () => [rows]), end: async () => {}, destroy() {} }
  })
  return opened
}

describe('setupConnection', () => {
  it('fetches the RSA key only from a loopback server', async (t) => {
    const opened = serve(t)
    await setupConnection({ host: '127.0.0.1' }, { multipleStatements: true })
    await setupConnection({ host: 'db.example.com' })
    assert.deepEqual(
      opened.map((cfg) => cfg.allowPublicKeyRetrieval),
      [true, false],
    )
    assert.equal(opened[0].multipleStatements, true)
  })
})

describe('withServerKey', () => {
  it("pins a loopback server's key", async (t) => {
    serve(t)
    assert.deepEqual(await withServerKey(store), { ...store, serverPublicKey: KEY })
  })

  it('reads the connection from a DSN', async (t) => {
    const opened = serve(t)
    const dsnStore = { type: 'mysql', dsn: 'mysql://nt:pw@localhost/nictool' }
    assert.equal((await withServerKey(dsnStore)).serverPublicKey, KEY)
    assert.equal(opened[0].host, 'localhost')
  })

  it('leaves the store as it is when there is no key to pin', async (t) => {
    const cases = [
      [{ type: 'json', path: '/data' }],
      [{ ...store, host: 'db.example.com' }],
      [{ type: 'mysql', dsn: 'not a url' }],
      [store, { rows: [] }],
      [store, { login: false }],
    ]
    for (const [given, server] of cases) {
      serve(t, server)
      assert.deepEqual(await withServerKey(given), given)
      t.mock.restoreAll()
    }
  })
})

describe('upgradeRefusal', () => {
  const version = (v) => ({ rows: [{ v }] })

  it('adopts a database at 2.43 or later', async (t) => {
    for (const v of ['2.43', '3.0']) {
      serve(t, version(v))
      assert.equal(await upgradeRefusal(store), null, v)
      t.mock.restoreAll()
    }
  })

  it('refuses an older database, or one without a db_version', async (t) => {
    serve(t, version('2.42'))
    assert.match(
      await upgradeRefusal(store),
      /schema v2\.42\. Upgrade NicTool 2 to 2\.43/,
    )
    t.mock.restoreAll()

    serve(t, {
      query: async () => Promise.reject(new Error("Table 'nt_options' doesn't exist")),
    })
    assert.match(await upgradeRefusal(store), /schema v\?\./)
  })

  it('refuses a store it cannot reach', async (t) => {
    serve(t, { login: false })
    assert.equal(await upgradeRefusal(store), 'ER_ACCESS_DENIED_ERROR: Access denied')
  })

  it('refuses a store that is not MySQL', async () => {
    assert.match(await upgradeRefusal({ type: 'json', path: '/data' }), /MySQL database/)
  })
})
