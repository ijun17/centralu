import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appKeyOf, errorMessage, type ExternalAppInfo } from '@cc/protocol'
import type { AppLifecycle } from './app-lifecycle.js'
import type { AppEntry } from './app-entry.js'
import { MANIFEST_FILE, MANIFEST_VERSION, appIdRefusal, parseManifest } from './manifest.js'
import type { AppRef } from './ref.js'
import type { ExternalAppsDeps } from './runtime-types.js'
import { AppUnavailableError } from './unavailable.js'
import { realOs } from '../../os/real.js'

export type FoldersHost = {
  disposed(): boolean
  readonly deps: Pick<ExternalAppsDeps, 'dataRoot' | 'reservedIds' | 'projects'>
  rescanUser(): void
  refresh(): void
  rootEntry(appId: string): AppEntry | undefined
  find(ref: AppRef): AppEntry | undefined
  require(ref: AppRef): AppEntry
  info(e: AppEntry): ExternalAppInfo
  dataDirOf(ref: AppRef): string
  readonly removing: Set<string>
  readonly lifecycle: AppLifecycle
}

export type ServerAppSpec = { id: string; name: string; description: string; server: { command: string; args: string[] } }

export type MakeProject = (name: string, fill: (path: string) => void) => Promise<{ id: string; path: string }>

export async function installRootApp(host: FoldersHost, spec: ServerAppSpec, makeProject: MakeProject): Promise<ExternalAppInfo> {
  if (host.disposed()) throw new AppUnavailableError('The add-on runtime has shut down')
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
  if (!parsed.ok) throw new AppUnavailableError(`This cannot become an add-on — ${parsed.error}`)

  host.refresh()
  const held = host.rootEntry(spec.id)
  const same =
    held?.manifest?.server.command === spec.server.command &&
    JSON.stringify(held.manifest.server.args) === JSON.stringify(spec.server.args)
  if (held && same) return host.info(held)
  return placeRootApp(host, spec.id, text, makeProject)
}

async function placeRootApp(host: FoldersHost, appId: string, text: string, makeProject: MakeProject): Promise<ExternalAppInfo> {
  const project = await makeProject(appId, (path) => {
    try {
      writeFileSync(join(path, MANIFEST_FILE), text + '\n')
    } catch (err) {
      throw new AppUnavailableError(`Could not write the add-on's manifest in ${path}: ${errorMessage(err)}`)
    }
  })
  host.refresh()
  const made = host.find({ projectId: project.id, appId })
  if (!made) throw new AppUnavailableError(`The add-on's manifest was written, but discovery did not find it: ${project.path}`)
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
    throw new AppUnavailableError("A project add-on is part of the project's repository — remove it there")
  }
  host.rescanUser()
  const e = host.require(ref)
  const key = appKeyOf(ref)
  host.removing.add(key)
  try {
    await host.lifecycle.halt(e, 'add-on removed', { awaitTree: true })
    moveToAppTrash(host.deps.dataRoot, e.dir, ref.appId)
  } finally {
    host.removing.delete(key)
  }
  host.rescanUser()
}
