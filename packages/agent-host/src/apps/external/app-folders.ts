import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appKeyOf, type ExternalAppInfo } from '@cc/protocol'
import type { AppLifecycle } from './app-lifecycle.js'
import type { AppEntry } from './app-entry.js'
import { MANIFEST_FILE, MANIFEST_VERSION, appIdRefusal, parseManifest } from './manifest.js'
import { AppFolderTaken, placeAppFolder } from './placement.js'
import type { AppRef } from './ref.js'
import type { ExternalAppsDeps } from './runtime-types.js'
import { AppUnavailableError } from './unavailable.js'
import { realOs } from '../../os/real.js'

export type FoldersHost = {
  disposed(): boolean
  readonly deps: Pick<ExternalAppsDeps, 'dataRoot' | 'reservedIds' | 'projects'>
  rescanUser(): void
  find(ref: AppRef): AppEntry | undefined
  require(ref: AppRef): AppEntry
  info(e: AppEntry): ExternalAppInfo
  dataDirOf(ref: AppRef): string
  readonly removing: Set<string>
  readonly lifecycle: AppLifecycle
}

export type UserAppSpec = { id: string; name: string; description: string; server: { command: string; args: string[] } }

export function installUserApp(host: FoldersHost, spec: UserAppSpec): ExternalAppInfo {
  if (host.disposed()) throw new AppUnavailableError('The app runtime has shut down')
  const refusal = appIdRefusal(spec.id, host.deps.reservedIds)
  if (refusal) throw new AppUnavailableError(refusal)
  const text = JSON.stringify(
    {
      manifestVersion: MANIFEST_VERSION,
      id: spec.id,
      name: spec.name,
      version: '1.0.0',
      description: spec.description,
      server: { command: spec.server.command, args: spec.server.args },
    },
    null,
    2,
  )
  const parsed = parseManifest(text)
  if (!parsed.ok) throw new AppUnavailableError(`This cannot become an app — ${parsed.error}`)

  host.rescanUser()
  const ref: AppRef = { projectId: null, appId: spec.id }
  const alreadyThere = () => new AppUnavailableError(`Your user folder already has an app "${spec.id}" — use another name, or remove that app first`)
  const held = host.find(ref)
  if (held) {
    const same =
      held.manifest?.server.command === spec.server.command &&
      JSON.stringify(held.manifest.server.args) === JSON.stringify(spec.server.args)
    if (same) return host.info(held)
    throw alreadyThere()
  }

  let dir: string
  try {
    dir = placeAppFolder(host.deps.dataRoot, null, spec.id, (staging) => {
      mkdirSync(staging)
      writeFileSync(join(staging, MANIFEST_FILE), text + '\n')
    })
  } catch (err) {
    if (err instanceof AppFolderTaken) throw alreadyThere()
    throw new AppUnavailableError(`Could not write the app folder: ${(err as Error).message}`)
  }
  mkdirSync(host.dataDirOf(ref), { recursive: true })
  host.rescanUser()
  const made = host.find(ref)
  if (!made) throw new AppUnavailableError(`The app folder was written, but discovery did not find it: ${dir}`)
  return host.info(made)
}

export function appTrashEntry(dataRoot: string, appId: string, at: number): string {
  return join(dataRoot, 'app-trash', `${appId}-${at}`)
}

export function moveToAppTrash(dataRoot: string, dir: string, appId: string, at = Date.now()): string {
  const trash = join(dataRoot, 'app-trash')
  mkdirSync(trash, { recursive: true })
  const to = appTrashEntry(dataRoot, appId, at)
  realOs().files.renameSync(dir, to)
  return to
}

export async function removeUserApp(host: FoldersHost, ref: AppRef): Promise<void> {
  if (ref.projectId !== null) {
    throw new AppUnavailableError("A project app is part of the project's repository — remove it there")
  }
  host.rescanUser()
  const e = host.require(ref)
  const key = appKeyOf(ref)
  host.removing.add(key)
  try {
    await host.lifecycle.halt(e, 'app removed', { awaitTree: true })
    moveToAppTrash(host.deps.dataRoot, e.dir, ref.appId)
  } finally {
    host.removing.delete(key)
  }
  host.rescanUser()
}
