import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { removeDataQuietly } from '../../dev-services/data-folder.js'
import { realOs } from '../../os/real.js'
import type { Os } from '../../os/port.js'
import { VERSIONS_REL } from './versions.js'

export async function carryMiniappFiles(dataRoot: string, fromKey: string, toKey: string, { os = realOs(), stepMs = CARRY_STEP_MS }: { os?: Os; stepMs?: number } = {}): Promise<void> {
  const copy = (from: string, to: string) => copyFolderOnce(os, stepMs, from, to)
  await copy(join(dataRoot, 'app-data', fromKey), join(dataRoot, 'app-data', toKey))
  for (const suffix of ['.log', '.log.1']) copyFileOnce(join(dataRoot, 'app-logs', fromKey + suffix), join(dataRoot, 'app-logs', toKey + suffix))
  await copy(join(dataRoot, VERSIONS_REL, fromKey), join(dataRoot, VERSIONS_REL, toKey))
}

const CARRY_STEP_MS = 5000

const LEFTOVER = /\.carry-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function sweepCarryLeftovers(dataRoot: string): void {
  for (const area of ['app-data', 'app-logs', VERSIONS_REL]) {
    let scopes: string[] = []
    try {
      scopes = readdirSync(join(dataRoot, area))
    } catch {
      continue
    }
    for (const scope of scopes) {
      let names: string[] = []
      try {
        names = readdirSync(join(dataRoot, area, scope))
      } catch {
        continue
      }
      for (const name of names) if (LEFTOVER.test(name)) removeDataQuietly(join(dataRoot, area, scope, name), '[apps]')
    }
  }
}

async function copyFolderOnce(os: Os, stepMs: number, from: string, to: string): Promise<void> {
  if (!existsSync(from) || existsSync(to)) return
  mkdirSync(dirname(to), { recursive: true })
  const tmp = `${to}.carry-${randomUUID()}`
  try {
    await os.files.promises.cp(from, tmp, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, links: { from, to }, stepMs })
    realOs().files.renameSync(tmp, to)
  } catch (e) {
    removeDataQuietly(tmp, '[apps]')
    throw e
  }
}

function copyFileOnce(from: string, to: string): void {
  if (!existsSync(from) || existsSync(to)) return
  mkdirSync(dirname(to), { recursive: true })
  const tmp = `${to}.carry-${randomUUID()}`
  copyFileSync(from, tmp)
  realOs().files.renameSync(tmp, to)
}
