import { EventEmitter } from 'node:events'
import { fork } from 'node:child_process'

import { etcDir } from './config.js'

const RESTART_DELAY_MS = 1000
const MAX_RESTART_DELAY_MS = 30_000
const MAX_FAILED_STARTS = 5
const READY_TIMEOUT_MS = 30_000

/**
 * Runs @nictool/api as a supervised child bound to a TCP port, restarting it if
 * it exits unexpectedly. The alternative in_process mode dispatches through
 * Hapi's inject() instead and never binds a socket.
 */
export class ApiProcess extends EventEmitter {
  constructor({
    configDir,
    host = 'localhost',
    port,
    apiModule,
    restartDelayMs = RESTART_DELAY_MS,
    readyTimeoutMs = READY_TIMEOUT_MS,
  }) {
    super()
    this.configDir = configDir
    this.host = host
    this.port = port
    this.apiModule = apiModule
    this.restartDelayMs = restartDelayMs
    this.readyTimeoutMs = readyTimeoutMs
    this.child = null
    this.stopping = false
    this.failedStarts = 0
    this._restartTimer = null
  }

  get url() {
    return `http://${this.host}:${this.port}`
  }

  /** Resolves once the API is listening; rejects if it exits or stalls first. */
  async start() {
    this.stopping = false
    const child = fork(
      new URL('./api-child.js', import.meta.url),
      this.apiModule ? [this.apiModule] : [],
      {
        env: {
          ...process.env,
          NICTOOL_CONF_DIR: etcDir(this.configDir),
          NICTOOL_HTTP_HOST: this.host,
          NICTOOL_HTTP_PORT: String(this.port),
        },
        stdio: 'inherit',
      },
    )
    this.child = child

    try {
      await listening(child, this.readyTimeoutMs)
    } catch (err) {
      if (this.child === child) this.child = null
      throw err
    }

    this.failedStarts = 0
    child.once('exit', (code, signal) => this._exited(child, code, signal))
    console.log(`API listening on ${this.url} (pid ${child.pid})`)
    this.emit('started', child.pid)
    return child.pid
  }

  _exited(child, code, signal) {
    if (this.child === child) this.child = null
    if (this.stopping) return
    console.error(`API exited unexpectedly (code=${code} signal=${signal}); restarting`)
    this.emit('exit', code, signal)
    this._scheduleRestart()
  }

  _scheduleRestart() {
    const delay = Math.min(
      this.restartDelayMs * 2 ** this.failedStarts,
      MAX_RESTART_DELAY_MS,
    )
    this._restartTimer = setTimeout(async () => {
      this._restartTimer = null
      if (this.stopping) return
      try {
        await this.start()
      } catch (err) {
        this.failedStarts += 1
        if (this.failedStarts >= MAX_FAILED_STARTS) {
          this.emit(
            'error',
            new Error(
              `API failed to start ${this.failedStarts} times in a row, not restarting: ${err.message}`,
            ),
          )
          return
        }
        console.error(`API restart failed: ${err.message}`)
        this._scheduleRestart()
      }
    }, delay)
    this._restartTimer.unref()
  }

  async stop() {
    this.stopping = true
    clearTimeout(this._restartTimer)
    this._restartTimer = null
    const child = this.child
    if (!child) return

    await new Promise((resolve) => {
      child.once('exit', resolve)
      child.kill('SIGTERM')
    })
    this.child = null
    this.emit('stopped')
  }
}

function listening(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    const done = (err) => {
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('exit', onExit)
      if (err) reject(err)
      else resolve()
    }
    const onMessage = (msg) => {
      if (msg?.type === 'listening') done()
    }
    const onExit = (code, signal) =>
      done(new Error(`API exited before listening (code=${code} signal=${signal})`))
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done(new Error(`API did not start listening within ${timeoutMs / 1000}s`))
    }, timeoutMs)
    child.on('message', onMessage)
    child.once('exit', onExit)
  })
}

export default ApiProcess
