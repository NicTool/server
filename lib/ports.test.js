import assert from 'node:assert/strict'
import net from 'node:net'
import { describe, it, before, after } from 'node:test'

import { choosePort, randomAvailablePort, resolvePort } from './ports.js'

let held
before(async () => {
  held = net.createServer()
  await new Promise((r) => held.listen(0, r))
})
after(() => new Promise((r) => held.close(r)))

describe('ports', () => {
  it('skips a preferred port in use for the next free one', async () => {
    const taken = held.address().port
    const free = await randomAvailablePort()
    assert.deepEqual(await choosePort(null, [undefined, taken, free]), {
      port: free,
      random: false,
    })
  })

  it('falls back to a random port, and says so', async () => {
    const { port, random } = await choosePort(null, [held.address().port])
    assert.equal(random, true)
    assert.ok(port > 0 && port !== held.address().port)
  })

  it('has no preference for an unset port', async () => {
    assert.equal(await resolvePort(null, undefined), null)
  })
})
