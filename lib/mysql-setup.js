import mysql from 'mysql2/promise'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1'])

/**
 * Parse a mysql:// DSN into a mysql2 connection config. Throws if the DSN is
 * not a well-formed mysql URL.
 */
export function parseMysqlDsn(dsn) {
  const u = new URL(dsn)
  if (u.protocol !== 'mysql:') throw new Error('DSN must use the mysql:// scheme')
  return {
    host: u.hostname || '127.0.0.1',
    port: u.port ? Number(u.port) : 3306,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
  }
}

/**
 * A configurator connection. Over plain TCP, a caching_sha2_password login
 * after a MySQL restart needs the server's RSA key. On loopback, with the
 * operator at hand, the configurator is where that key is first trusted.
 */
export function setupConnection(cfg, options = {}) {
  return mysql.createConnection({
    ...cfg,
    connectTimeout: 4000,
    allowPublicKeyRetrieval: LOOPBACK.has(cfg.host),
    ...options,
  })
}

function storeConnection({ dsn, host, port, user, password, database }) {
  return host
    ? { host, port: port ?? 3306, user, password, database }
    : parseMysqlDsn(dsn)
}

/**
 * The store with a loopback server's RSA key pinned, so the API and the
 * nameservers log in over plain TCP without fetching it.
 */
export async function withServerKey(store) {
  if (store?.type !== 'mysql') return store
  let cfg
  try {
    cfg = storeConnection(store)
  } catch {
    return store
  }
  if (!LOOPBACK.has(cfg.host)) return store

  let conn
  try {
    conn = await setupConnection(cfg)
    const [rows] = await conn.query(
      "SHOW STATUS LIKE 'Caching_sha2_password_rsa_public_key'",
    )
    const key = rows[0]?.Value
    return key ? { ...store, serverPublicKey: key } : store
  } catch {
    return store
  } finally {
    await conn?.end().catch(() => conn.destroy())
  }
}

export async function dbVersion(conn) {
  try {
    const [rows] = await conn.query(
      "SELECT option_value AS v FROM nt_options WHERE option_name = 'db_version'",
    )
    return rows[0]?.v ?? null
  } catch {
    return null
  }
}

/** Why an upgrade cannot adopt the store, or null when it can. */
export async function upgradeRefusal(store) {
  if (store.type !== 'mysql') return 'An upgrade adopts a NicTool 2 MySQL database'
  let conn
  try {
    conn = await setupConnection(storeConnection(store))
    const version = await dbVersion(conn)
    if (parseFloat(version) >= 2.43) return null
    return `Found NicTool schema v${version ?? '?'}. Upgrade NicTool 2 to 2.43 (its sql/upgrade.pl) first`
  } catch (err) {
    return err.code ? `${err.code}: ${err.message}` : err.message
  } finally {
    await conn?.end().catch(() => conn.destroy())
  }
}
