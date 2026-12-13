import { FATAL, GitHubError } from './github.mjs'

export async function readBack(read) {
  try {
    return await read()
  } catch (e) {
    if (e instanceof GitHubError && FATAL.has(e.kind)) throw e
    return null
  }
}
