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

export function storeConnection({ dsn, host, port, user, password, database }) {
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
