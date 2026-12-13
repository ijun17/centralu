import { failure, viewFailure } from './reply.mjs'

let writes = Promise.resolve()
function oneAtATime(fn) {
  const run = writes.then(fn, fn)
  writes = run.catch(() => {})
  return run
}

export const answering =
  (fn, prefix = '') =>
  async (args, ctx) => {
    try {
      return await fn(args, ctx)
    } catch (e) {
      return failure(e, typeof prefix === 'function' ? prefix(args) : prefix)
    }
  }
export const forView = (fn) => async (args) => {
  try {
    return await fn(args)
  } catch (e) {
    return viewFailure(e)
  }
}
export const serially = (fn) => (args, ctx) => oneAtATime(() => fn(args, ctx))
