import { realOs } from '../os/real.js'
import { treeBytes } from './entry-sizes.js'

export async function dataBytes(path: string): Promise<number> {
  return (await treeBytes(path, Infinity, Infinity)) ?? 0
}

export async function removeData(path: string): Promise<void> {
  await realOs().files.promises.rm(path, { recursive: true, force: true })
}

export function removeDataSync(path: string): void {
  realOs().files.rmSync(path, { recursive: true, force: true })
}

export function removeDataQuietly(path: string, prefix: string, remove: (path: string) => void = removeDataSync): void {
  try {
    remove(path)
  } catch (e) {
    console.error(`${prefix} could not remove ${path}: ${e instanceof Error ? e.message : String(e)}`)
  }
}
