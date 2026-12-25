export function nextRun<T>(run: () => Promise<T>): () => Promise<T> {
  let waiting: Promise<T> | null = null
  let last: Promise<unknown> = Promise.resolve()
  const start = () => {
    waiting = null
    return run()
  }
  return () => {
    if (waiting) return waiting
    waiting = last.catch(() => {}).then(start)
    last = waiting
    return waiting
  }
}
