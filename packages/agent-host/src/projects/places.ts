import { randomUUID } from 'node:crypto'
import type { ProjectInfo } from '@cc/protocol'
import { errorMessage, gitSourceError } from '@cc/protocol'
import type { SessionCore } from '../sessions/port.js'
import { removeData } from '../dev-services/data-folder.js'
import { gitValidBranchName } from '../dev-services/git-worktree.js'
import { runGit } from '../dev-services/git-exec.js'
import { canonicalPath } from '../dev-services/path-guard.js'
import { rpcError } from '../kernel/rpc-error.js'
import { isUuid } from '../kernel/uuid.js'
import { realOs } from '../os/real.js'
import { isMissing } from '../os/errors.js'
import { isHeld, PLACE_MOVE_WAITS_MS } from '../os/held.js'
import { sleep } from '../timing.js'
import { shownRepository, startBranch } from './project-clone.js'
import { makeProjectFolder, projectFolderTarget, type ProjectFolderTarget } from './project-folder.js'

export type PlaceHost = Pick<SessionCore, 'emit' | 'store'> & { readonly worktreeRoot: string }

type PlaceRegistry = { projectInfo(id: string, path: string): Promise<ProjectInfo>; setWorktreeTrunk(id: string, branch: string): Promise<void> }

export type PlaceSpec = { project: { id: string; name: string }; git: string; branch: string; callerBranch?: string; trunk?: string; settings?: Pick<ProjectInfo, 'defaultTool' | 'defaultModels' | 'worktreeSetup'> }

export type PlaceMade = ProjectInfo & { base: string; forkedAt: string; fromCaller: boolean }

export async function makePlace(
  host: PlaceHost,
  registry: PlaceRegistry,
  clone: (git: string, into: string, cwd: string) => Promise<void>,
  hub: { id: string; name: string },
  spec: PlaceSpec,
): Promise<PlaceMade> {
  const urlError = gitSourceError(spec.git)
  if (urlError) throw rpcError(urlError)
  if (!(await gitValidBranchName(spec.branch))) throw rpcError(`"${spec.branch}" is not a branch name.`)
  const id = randomUUID()
  const parent = placeFolder(host, id)
  host.store.projects.beginPlace(id, { hub, project: spec.project })
  realOs().files.mkdirSync(parent, { recursive: true })
  let base: string
  let forkedAt: string
  let from: string | null
  let target: ProjectFolderTarget
  try {
    target = projectFolderTarget({ name: spec.project.name, parent }, null)
    makeProjectFolder(target)
    console.error(`[projects] cloning ${shownRepository(spec.git)} into ${target.path} as a place of ${spec.project.name} on ${hub.name}`)
    await clone(spec.git, target.path, parent)
    const cloned = (await runGit(target.path, ['rev-parse', '--symbolic-full-name', 'HEAD'])).trim().replace(/^refs\/heads\//, '')
    from = await startBranch(target.path, spec.branch, [spec.callerBranch, spec.trunk])
    forkedAt = (await runGit(target.path, ['rev-parse', 'HEAD'])).trim()
    base = `${from ?? cloned} at ${(await runGit(target.path, ['rev-parse', '--short', 'HEAD'])).trim()}`
    host.store.together(() => {
      host.store.projects.addPlace({ id, path: target.path, name: spec.project.name }, { hub, project: spec.project })
      keepSettings(host, id, spec)
    })
    await registry.setWorktreeTrunk(id, spec.trunk ?? cloned).catch((e: unknown) => console.error(`[projects] ${id} keeps no trunk: ${errorMessage(e)}`))
  } catch (e) {
    await removeData(parent)
    host.store.projects.forgetPlace(id)
    console.error(`[projects] place in ${parent} not made, folder removed: ${errorMessage(e)}`)
    throw e
  }
  host.emit({ type: 'projects_changed', added: id })
  return { ...(await registry.projectInfo(id, target.path)), base, forkedAt, fromCaller: from !== null && from === spec.callerBranch }
}

function keepSettings({ store }: PlaceHost, id: string, { settings }: PlaceSpec): void {
  if (!settings) return
  if (settings.defaultTool) store.projects.setProjectDefaultTool(id, settings.defaultTool)
  for (const [tool, picked] of Object.entries(settings.defaultModels)) store.projects.setProjectToolDefaults(id, tool, picked)
  store.projects.setWorktreeSetup(id, settings.worktreeSetup)
}

export async function sweepUnfinishedPlaces(host: Pick<PlaceHost, 'store' | 'worktreeRoot'>, deletePlace: (id: string) => Promise<void>, stopping: AbortSignal): Promise<void> {
  const unfinished = host.store.projects.unfinishedPlaces().filter(isUuid)
  const sweep = async (folder: string, why: string, removed: () => void | Promise<void>) => {
    try {
      if (!(await removedBeforeStop(folder, stopping))) return
      await removed()
      console.error(`[projects] removed ${folder}: ${why}`)
    } catch (e) {
      console.error(`[projects] ${folder} stays for now, ${why}: ${errorMessage(e)}`)
    }
  }
  for (const id of unfinished) await sweep(placeFolder(host, id), 'a place left part way', () => host.store.projects.forgetPlace(id))
  const places = realOs().paths.path.join(host.worktreeRoot, 'places')
  const names = await realOs().files.promises.readdir(places).catch((e: unknown) => {
    if (isMissing(e)) return []
    throw e
  })
  for (const name of names) {
    const id = name.startsWith('.gone-') ? name.slice('.gone-'.length) : ''
    if (isUuid(id)) await sweep(realOs().paths.path.join(places, name), 'its removal was cut off part way', async () => (host.store.projects.placeOf(id) ? deletePlace(id) : undefined))
  }
}

async function removedBeforeStop(folder: string, stopping: AbortSignal): Promise<boolean> {
  if (stopping.aborted) return false
  let stop = () => {}
  const stopped = new Promise<false>((resolve) => {
    stop = () => resolve(false)
    stopping.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([removeData(folder).then(() => true), stopped])
  } finally {
    stopping.removeEventListener('abort', stop)
  }
}

export type MoveAside = { moved: true } | { moved: false; error: unknown }

export async function whileHeld(op: () => Promise<void>, stopping?: AbortSignal, waits: readonly number[] = PLACE_MOVE_WAITS_MS): Promise<MoveAside | null> {
  let error: unknown = null
  for (const ms of waits) {
    if (ms && !(await sleep(ms, stopping).then(() => true, () => false))) return null
    try {
      await op()
      return { moved: true }
    } catch (e) {
      error = e
      if (!isHeld(e)) break
    }
  }
  return { moved: false, error }
}

export const asideFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string): string => realOs().paths.path.join(host.worktreeRoot, 'places', `.aside-${id}`)

export const goneFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string): string => realOs().paths.path.join(host.worktreeRoot, 'places', `.gone-${id}`)

const placeFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string): string => realOs().paths.path.join(host.worktreeRoot, 'places', id)

const inPlaceFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string, path: string): boolean => isUuid(id) && realOs().paths.inside(canonicalPath(placeFolder(host, id)), canonicalPath(path))

export const isPlace = (host: Pick<PlaceHost, 'store' | 'worktreeRoot'>, project: { id: string; path: string }): boolean =>
  host.store.projects.placeOf(project.id) !== undefined || inPlaceFolder(host, project.id, project.path)
