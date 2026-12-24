import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { apiCaPath } from './remote-api.js'

const execFileAsync = promisify(execFile)

export const apiCaKeyPath = (configDir) => apiCaPath(configDir).replace(/\.pem$/, '.key')

// RFC 1123 host names
const LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?'
const HOSTNAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`)

/** The subjectAltName for a certificate naming host, or null if host is neither a name nor an IP. */
export function subjectAltName(host) {
  if (typeof host !== 'string') return null
  if (net.isIP(host)) return `IP:${host}`
  if (HOSTNAME.test(host)) return `DNS:${host}`
  return null
}

let previous = Promise.resolve()

/**
 * A certificate and key for the API at host, signed by the server's own CA,
 * which is created on first use. Returns null when etc/tls/api-ca.pem was put
 * there by the operator: with no key beside it, the operator issues the API's
 * certificate. Serialized, so concurrent first calls create one CA.
 */
export function issueApiCertificate(configDir, host) {
  const current = previous.then(() => issue(configDir, host))
  previous = current.catch(() => {})
  return current
}

async function issue(configDir, host) {
  const san = subjectAltName(host)
  if (!san) throw new Error(`not a host name or IP address: ${host}`)
  if (!(await ensureCa(configDir))) return null

  return withTempDir(async (file) => {
    await fs.writeFile(
      file('leaf.cnf'),
      [
        '[req]',
        'distinguished_name = dn',
        'prompt = no',
        '[dn]',
        'CN = nictool-api',
        '[leaf]',
        `subjectAltName = ${san}`,
        'basicConstraints = critical, CA:FALSE',
        'keyUsage = critical, digitalSignature, keyEncipherment',
        'extendedKeyUsage = serverAuth',
        '',
      ].join('\n'),
    )
    await openssl([
      ...['req', '-new', '-config', file('leaf.cnf'), '-newkey', 'rsa:2048', '-nodes'],
      ...['-keyout', file('key.pem'), '-out', file('csr.pem')],
    ])
    await openssl([
      ...['x509', '-req', '-in', file('csr.pem'), '-sha256', '-days', '825'],
      ...['-CA', apiCaPath(configDir), '-CAkey', apiCaKeyPath(configDir)],
      ...['-set_serial', `0x${crypto.randomBytes(16).toString('hex')}`],
      ...['-extfile', file('leaf.cnf'), '-extensions', 'leaf', '-out', file('cert.pem')],
    ])
    const [key, cert] = await Promise.all([
      fs.readFile(file('key.pem'), 'utf8'),
      fs.readFile(file('cert.pem'), 'utf8'),
    ])
    return { key, cert }
  })
}

async function ensureCa(configDir) {
  const certPath = apiCaPath(configDir)
  const keyPath = apiCaKeyPath(configDir)
  const [haveCert, haveKey] = await Promise.all([exists(certPath), exists(keyPath)])
  if (haveCert) return haveKey

  await fs.mkdir(path.dirname(certPath), { recursive: true, mode: 0o700 })
  await withTempDir(async (file) => {
    await fs.writeFile(
      file('ca.cnf'),
      [
        '[req]',
        'distinguished_name = dn',
        'x509_extensions = ca',
        'prompt = no',
        '[dn]',
        'CN = NicTool API CA',
        '[ca]',
        'basicConstraints = critical, CA:TRUE, pathlen:0',
        'keyUsage = critical, keyCertSign, cRLSign',
        'subjectKeyIdentifier = hash',
        '',
      ].join('\n'),
    )
    await openssl([
      ...['req', '-x509', '-config', file('ca.cnf'), '-newkey', 'rsa:3072', '-nodes'],
      ...['-sha256', '-days', '3650', '-keyout', file('ca.key'), '-out', file('ca.pem')],
    ])
    // the key first, so a CA certificate is never on disk without it
    await fs.copyFile(file('ca.key'), keyPath)
    await fs.chmod(keyPath, 0o600)
    await fs.copyFile(file('ca.pem'), certPath)
  })
  console.log(`Created a CA for the API: ${certPath}`)
  return true
}

function openssl(argv) {
  return execFileAsync('openssl', argv)
}

async function withTempDir(callback) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nt-api-tls-'))
  try {
    return await callback((name) => path.join(dir, name))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function exists(file) {
  return fs.access(file).then(
    () => true,
    () => false,
  )
}
