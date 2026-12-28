import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, after } from 'node:test'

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

describe('ApiProcess', () => {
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
      const [err] = await once(api, 'error')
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
      const [second] = await once(api, 'started')
      assert.notEqual(second, first)
    } finally {
      delete process.env.NT_TEST_EXIT_AFTER_MS
      await api.stop()
    }
  })

  it('takes the API down with a server killed by SIGKILL', async () => {
    const parent = spawn(
      process.execPath,
      [fileURL(fixture('api-parent.js')), configDir],
      {
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    )
    let out = ''
    parent.stdout.on('data', (c) => (out += c))
    while (!/^\d+$/m.test(out)) await once(parent.stdout, 'data')
    const childPid = Number(out.match(/^(\d+)$/m)[1])
    assert.ok(alive(childPid))

    parent.kill('SIGKILL')
    const outlived = !(await gone(childPid))
    if (outlived) process.kill(childPid, 'SIGKILL')
    assert.equal(outlived, false, `API pid ${childPid} outlived its server`)
  })
})

function fileURL(href) {
  return new URL(href).pathname
}
