import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { removeDataQuietly } from '../../dev-services/data-folder.js'
import { assertExistingPathSync, isMissingPathError } from '../../dev-services/path-guard.js'
import { PROJECT_APPS_PARTS, USER_APPS_PARTS } from './discovery.js'
import { realOs } from '../../os/real.js'

export function nameTaken(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

function appFolderPath(root: string, projectId: string | null, id: string): string {
  return join(root, ...(projectId === null ? USER_APPS_PARTS : PROJECT_APPS_PARTS), id)
}

export function appFolderTaken(root: string, projectId: string | null, id: string): boolean {
  return nameTaken(appFolderPath(root, projectId, id))
}

export class AppFolderTaken extends Error {
  constructor(readonly dir: string) {
    super(`Something is already at ${dir}`)
    this.name = 'AppFolderTaken'
  }
}

export function appsFolderOf(root: string, projectId: string | null): string {
  return ensureDirInside(root, projectId === null ? USER_APPS_PARTS : PROJECT_APPS_PARTS)
}

export function placeAppFolder(root: string, projectId: string | null, id: string, fill: (staging: string) => void, remove?: (path: string) => void): string {
  const parent = appsFolderOf(root, projectId)
  const dir = join(parent, id)
  if (nameTaken(dir)) throw new AppFolderTaken(dir)
  const staging = join(parent, `.${id}.${randomUUID()}`)
  try {
    fill(staging)
    if (nameTaken(dir)) throw new AppFolderTaken(dir)
    realOs().files.renameSync(staging, dir)
  } catch (err) {
    removeDataQuietly(staging, '[apps]', remove)
    throw err
  }
  return dir
}

function ensureDirInside(root: string, parts: readonly string[]): string {
  for (let i = 1; i <= parts.length; i++) {
    const prefix = join(...parts.slice(0, i))
    try {
      if (!assertExistingPathSync(root, prefix).isDirectory()) throw new Error(`${prefix} is not a folder`)
    } catch (err) {
      if (!isMissingPathError(err)) throw err
      mkdirSync(join(root, prefix))
      assertExistingPathSync(root, prefix)
    }
  }
  return join(root, ...parts)
}
