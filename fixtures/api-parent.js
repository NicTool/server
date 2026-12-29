// Starts an ApiProcess and reports the child's pid, so a test can SIGKILL this
// process and watch what becomes of the child.
import ApiProcess from '../lib/api-process.js'

const api = new ApiProcess({
  configDir: process.argv[2],
  port: 1,
  apiModule: new URL('./api-listens.js', import.meta.url).href,
})
process.stdout.write(`${await api.start()}\n`)
setInterval(() => {}, 60_000)
