// Forked by ApiProcess. The IPC channel closes when the server dies, even by
// SIGKILL; an API left running would hold its port against the next start.
process.on('disconnect', () => process.exit(0))

const { start } = await import(process.argv[2] ?? '@nictool/api/routes/index.js')
await start()
process.send?.({ type: 'listening' })
