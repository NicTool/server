import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The real nictool-server, with its in-process API over a throwaway JSON
// store, for the live suite. Plain HTTP on a fixed port, so Playwright can
// wait on it and the session cookie needs no TLS.
const port = process.argv[2] ?? '5176'
const startJs = fileURLToPath(new URL('../../../bin/start.js', import.meta.url))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-e2e-live-'))
const etc = path.join(dir, 'etc')
fs.mkdirSync(etc, { recursive: true, mode: 0o700 })
const write = (name, value) =>
  fs.writeFileSync(path.join(etc, name), `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  })
write('nictool.json', { configured: true, api: { mode: 'in_process' } })
write('api.json', { store: { type: 'json', path: path.join(dir, 'data') } })

const server = spawn(process.execPath, [startJs, '-c', dir], {
  stdio: 'inherit',
  env: {
    ...process.env,
    NICTOOL_TLS: 'false',
    NICTOOL_HTTP_PORT: port,
    NICTOOL_BIND_HOST: '127.0.0.1',
  },
})

const cleanup = () => fs.rmSync(dir, { recursive: true, force: true })
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.kill(signal))
}
server.on('exit', (code, signal) => {
  cleanup()
  process.exit(code ?? (signal ? 1 : 0))
})
