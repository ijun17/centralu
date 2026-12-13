import { stat } from 'node:fs/promises'
import { raceTimeout } from '../../timing.js'

export async function newFile(path: string, statOf: (path: string) => Promise<unknown> = stat): Promise<boolean | undefined> {
  const found = statOf(path).then(
    () => false,
    (err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? true : undefined),
  )
  return raceTimeout(found, NEW_FILE_CHECK_MS, undefined)
}

const NEW_FILE_CHECK_MS = 300
