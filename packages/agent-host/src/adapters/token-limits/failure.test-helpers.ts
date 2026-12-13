import { LimitsFailure } from './failure.js'

export async function failureOf(read: Promise<unknown> | (() => unknown)): Promise<LimitsFailure> {
  try {
    await (typeof read === 'function' ? read() : read)
  } catch (e) {
    if (e instanceof LimitsFailure) return e
    throw e
  }
  throw new Error('did not fail')
}
