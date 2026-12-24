import fs from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'

import { etcDir } from './config.js'

export const apiCaPath = (configDir) => path.join(etcDir(configDir), 'tls', 'api-ca.pem')

const CERT_ERROR = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/

export function certificateHint(err) {
  if (!CERT_ERROR.test(err?.code ?? '')) return ''
  return '. To trust a private CA, save it as etc/tls/api-ca.pem and restart'
}

// Read once per server: a CA added later takes a restart.
async function agentFor(ctx) {
  ctx.apiAgent ??= fs
    .readFile(apiCaPath(ctx.configDir), 'utf8')
    .catch((err) => {
      if (err.code === 'ENOENT') return undefined
      throw err
    })
    .then((ca) => new https.Agent({ ca }))
  return ctx.apiAgent
}

// A path like //host/x would otherwise name a host of its own, and the
// request carries the user's Authorization header.
export function apiTarget(ctx, apiPath) {
  const base = new URL(ctx.apiRemoteUrl)
  const target = new URL(apiPath, base)
  return target.origin === base.origin ? target : null
}

/**
 * A request to the remote API at ctx.apiRemoteUrl. Its certificate is always
 * verified, even under NODE_TLS_REJECT_UNAUTHORIZED=0: the proxied requests
 * carry logins and session tokens. onError is attached before the request is
 * returned, as an 'error' with no listener would bring the server down.
 */
export async function remoteRequest(
  ctx,
  { method, path: apiPath, headers },
  { onResponse, onError },
) {
  const target = apiTarget(ctx, apiPath)
  if (!target) throw new Error(`refusing a path outside the API: ${apiPath}`)

  const { protocol, hostname, port } = new URL(ctx.apiRemoteUrl)
  const options = {
    protocol,
    // URL keeps an IPv6 address in brackets; http.request wants it bare
    hostname: hostname.replace(/^\[(.*)\]$/, '$1'),
    port,
    path: target.pathname + target.search,
    method,
    headers,
  }
  if (protocol === 'https:') {
    Object.assign(options, { agent: await agentFor(ctx), rejectUnauthorized: true })
  }
  const request = (protocol === 'https:' ? https : http).request(options, onResponse)
  request.on('error', onError)
  return request
}

export function remoteGet(ctx, apiPath, headers) {
  return new Promise((resolve, reject) => {
    const onResponse = (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () =>
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }),
      )
      res.on('error', reject)
    }
    remoteRequest(
      ctx,
      { method: 'GET', path: apiPath, headers },
      { onResponse, onError: reject },
    )
      .then((request) => request.end())
      .catch(reject)
  })
}
