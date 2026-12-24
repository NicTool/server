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

/**
 * A request to the remote API at ctx.apiRemoteUrl. Its certificate is always
 * verified, even under NODE_TLS_REJECT_UNAUTHORIZED=0: the proxied requests
 * carry logins and session tokens.
 */
export async function remoteRequest(ctx, { method, path: apiPath, headers }, onResponse) {
  const target = new URL(apiPath, ctx.apiRemoteUrl)
  if (target.protocol !== 'https:')
    return http.request(target, { method, headers }, onResponse)
  const agent = await agentFor(ctx)
  return https.request(
    target,
    { method, headers, agent, rejectUnauthorized: true },
    onResponse,
  )
}

export async function remoteGet(ctx, apiPath, headers) {
  const request = await remoteRequest(ctx, { method: 'GET', path: apiPath, headers })
  return new Promise((resolve, reject) => {
    request.on('response', (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () =>
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }),
      )
      res.on('error', reject)
    })
    request.on('error', reject)
    request.end()
  })
}
