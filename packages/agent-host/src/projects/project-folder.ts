import { errorMessage } from '@cc/protocol'
import { execFailure } from '../dev-services/exec-error.js'
import { lstatSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { PROJECTS_DIR, USER_DIR, folderNameError } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'

export type Platform = NodeJS.Platform

function pathFor(platform: Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}

export function projectsHome(platform: Platform = process.platform, home = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') return path.win32.join(env.USERPROFILE || home, USER_DIR, PROJECTS_DIR)
  return path.posix.join(home, USER_DIR, PROJECTS_DIR)
}

export interface ProjectFolderTarget {
  name: string
  parent: string
  path: string
  isDefault: boolean
}

function refuse(message: string): never {
  throw rpcError(message)
}

export function projectFolderTarget(
  spec: { name: string; parent?: string | null },
  home: string | null,
  platform: Platform = process.platform,
): ProjectFolderTarget {
  const p = pathFor(platform)
  const name = spec.name.trim()
  const nameError = folderNameError(name, platform === 'win32')
  if (nameError) refuse(nameError)
  const given = spec.parent?.trim()
  if (given && !p.isAbsolute(given)) refuse(`The location has to be a full path (${platform === 'win32' ? 'C:\\Users\\me\\code' : '/home/me/code'}).`)
  const base = given || home
  if (!base) refuse('There is no default location here — give a parent folder.')
  const parent = p.resolve(base)
  const isDefault = !given
  if (!isDefault) {
    let dir = false
    try {
      dir = statSync(parent).isDirectory()
    } catch {
      refuse(`There is no folder at ${parent}.`)
    }
    if (!dir) refuse(`${parent} is a file, not a folder.`)
  }
  const target = p.join(parent, name)
  let taken = false
  try {
    lstatSync(target)
    taken = true
  } catch {}
  if (taken) refuse(`Something named "${name}" is already in ${parent} — choose another name.`)
  return { name, parent, path: target, isDefault }
}

export function makeProjectFolder(target: ProjectFolderTarget): void {
  if (target.isDefault) mkdirSync(target.parent, { recursive: true })
  try {
    mkdirSync(target.path)
  } catch (e) {
    const code = execFailure(e).code
    if (code === 'EEXIST') refuse(`Something named "${target.name}" is already in ${target.parent} — choose another name.`)
    if (code === 'ENOENT') refuse(`There is no folder at ${target.parent}.`)
    refuse(`Could not make ${target.path}: ${errorMessage(e)}`)
  }
}
