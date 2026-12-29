// Stands in for the API's start(): resolves, then keeps the process alive.
export async function start() {
  setInterval(() => {}, 60_000)
  if (process.env.NT_TEST_EXIT_AFTER_MS) {
    setTimeout(() => process.exit(3), Number(process.env.NT_TEST_EXIT_AFTER_MS))
  }
}
