import net from 'node:net'

/** A port the OS picks as free. A null host probes every interface. */
export function randomAvailablePort(bindHost = null) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, bindHost ?? undefined, () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

/**
 * `preferred` if it can be bound on `bindHost`, otherwise null — whether it is
 * in use (EADDRINUSE) or privileged (EACCES).
 */
export function resolvePort(bindHost, preferred) {
  if (!preferred) return Promise.resolve(null)
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(null))
    probe.once('listening', () => {
      probe.close(() => resolve(preferred))
    })
    probe.listen(preferred, bindHost ?? undefined)
  })
}

/** The first of `preferred` that is free, else a random port, flagged as such. */
export async function choosePort(bindHost, preferred) {
  for (const port of preferred) {
    if (await resolvePort(bindHost, port)) return { port, random: false }
  }
  return { port: await randomAvailablePort(bindHost), random: true }
}
