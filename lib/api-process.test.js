import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, after } from 'node:test'
import { fileURLToPath } from 'node:url'

import ApiProcess from './api-process.js'

const fixture = (name) => new URL(`../fixtures/${name}`, import.meta.url).href
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-apiproc-'))
after(() => fs.rmSync(configDir, { recursive: true, force: true }))

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function gone(pid, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (!alive(pid)) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

// Restart timers are unref'd so they never hold a stopping server open; with
// no server here, hold the loop open while a test waits on one.
const waitingOn = async (fn) => {
  const keepAlive = setInterval(() => {}, 1000)
  try {
    return await fn()
  } finally {
    clearInterval(keepAlive)
  }
}

describe('ApiProcess', { timeout: 20_000 }, () => {
  it('reports the API started only once it is listening', async () => {
    const api = new ApiProcess({
      configDir,
      port: 1,
      apiModule: fixture('api-listens.js'),
    })
    const pid = await api.start()
    assert.equal(api.child.pid, pid)
    await api.stop()
    assert.equal(alive(pid), false)
  })

  it('refuses to start an API that exits before listening', async () => {
    const api = new ApiProcess({ configDir, port: 1, apiModule: fixture('api-fails.js') })
    await assert.rejects(api.start(), /exited before listening/)
    assert.equal(api.child, null)
  })

  it('gives up on an API that will not start, instead of restarting forever', async () => {
    const marker = path.join(configDir, 'started-once')
    fs.rmSync(marker, { force: true })
    const api = new ApiProcess({
      configDir,
      port: 1,
      apiModule: fixture('api-listens.js'),
      restartDelayMs: 5,
    })
    process.env.NT_TEST_EXIT_AFTER_MS = '20'
    try {
      await api.start()
      api.apiModule = fixture('api-fails.js')
      const [err] = await waitingOn(() => once(api, 'error'))
      assert.match(err.message, /failed to start 5 times in a row/)
      assert.equal(api.child, null)
    } finally {
      delete process.env.NT_TEST_EXIT_AFTER_MS
      await api.stop()
    }
  })

  it('restarts an API that exits after it was listening', async () => {
    process.env.NT_TEST_EXIT_AFTER_MS = '20'
    const api = new ApiProcess({
      configDir,
      port: 1,
      apiModule: fixture('api-listens.js'),
      restartDelayMs: 5,
    })
    try {
      const first = await api.start()
      const [second] = await waitingOn(() => once(api, 'started'))
      assert.notEqual(second, first)
    } finally {
      delete process.env.NT_TEST_EXIT_AFTER_MS
      await api.stop()
    }
  })

  it('takes the API down with a server killed by SIGKILL', async () => {
    const parent = spawn(
      process.execPath,
      [fileURLToPath(fixture('api-parent.js')), configDir],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    )
    const childPid = await new Promise((resolve, reject) => {
      let out = ''
      parent.stdout.on('data', (c) => {
        out += c
        const pid = out.match(/^(\d+)$/m)?.[1]
        if (pid) resolve(Number(pid))
      })
      parent.once('exit', (code) =>
        reject(new Error(`parent exited first (code ${code})`)),
      )
    })
    assert.ok(alive(childPid))

    parent.kill('SIGKILL')
    const outlived = !(await gone(childPid))
    if (outlived) process.kill(childPid, 'SIGKILL')
    assert.equal(outlived, false, `API pid ${childPid} outlived its server`)
  })
})
