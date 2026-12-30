import { randomUUID } from 'node:crypto'
import type { ProjectInfo } from '@cc/protocol'
import { errorMessage, gitSourceError } from '@cc/protocol'
import type { SessionCore } from '../sessions/port.js'
import { removeData } from '../dev-services/data-folder.js'
import { gitValidBranchName, gitWorktreeDirty, gitWorktreeList, uncommittedWork, UNPUBLISHED_UNKNOWN } from '../dev-services/git-worktree.js'
import { runGit } from '../dev-services/git-exec.js'
import { canonicalPath, canonicalPathLater } from '../dev-services/path-guard.js'
import { rpcError } from '../kernel/rpc-error.js'
import { isUuid } from '../kernel/uuid.js'
import { realOs } from '../os/real.js'
import { isMissing } from '../os/errors.js'
import { isHeld } from '../os/held.js'
import { sleep } from '../timing.js'
import { shownRepository, startBranch } from './project-clone.js'
import { makeProjectFolder, projectFolderTarget, type ProjectFolderTarget } from './project-folder.js'

export type PlaceHost = Pick<SessionCore, 'emit' | 'store'> & { readonly worktreeRoot: string }

export type PlaceSpec = { project: { id: string; name: string }; git: string; branch: string; callerBranch?: string; trunk?: string; settings?: Pick<ProjectInfo, 'defaultTool' | 'defaultModels' | 'worktreeSetup'> }

export type PlaceMade = ProjectInfo & { base: string; fromCaller: boolean }

export async function makePlace(
  host: PlaceHost,
  registry: { projectInfo: (id: string, path: string) => Promise<ProjectInfo> },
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
  let from: string | null
  let target: ProjectFolderTarget
  try {
    target = projectFolderTarget({ name: spec.project.name, parent }, null)
    makeProjectFolder(target)
    console.error(`[projects] cloning ${shownRepository(spec.git)} into ${target.path} as a place of ${spec.project.name} on ${hub.name}`)
    await clone(spec.git, target.path, parent)
    const cloned = (await runGit(target.path, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    from = await startBranch(target.path, spec.branch, [spec.callerBranch, spec.trunk])
    base = `${from ?? cloned} at ${(await runGit(target.path, ['rev-parse', '--short', 'HEAD'])).trim()}`
    host.store.projects.addPlace({ id, path: target.path, name: spec.project.name }, { hub, project: spec.project })
    keepSettings(host, id, spec)
  } catch (e) {
    await removeData(parent)
    host.store.projects.forgetPlace(id)
    console.error(`[projects] place in ${parent} not made, folder removed: ${errorMessage(e)}`)
    throw e
  }
  host.emit({ type: 'projects_changed', added: id })
  return { ...(await registry.projectInfo(id, target.path)), base, fromCaller: from !== null && from === spec.callerBranch }
}

function keepSettings({ store }: PlaceHost, id: string, { trunk, settings }: PlaceSpec): void {
  if (trunk) store.projects.setWorktreeTrunk(id, trunk)
  if (!settings) return
  if (settings.defaultTool) store.projects.setProjectDefaultTool(id, settings.defaultTool)
  for (const [tool, picked] of Object.entries(settings.defaultModels)) store.projects.setProjectToolDefaults(id, tool, picked)
  store.projects.setWorktreeSetup(id, settings.worktreeSetup)
}

export async function sweepUnfinishedPlaces(host: Pick<PlaceHost, 'store' | 'worktreeRoot'>, stopping: AbortSignal): Promise<void> {
  const unfinished = host.store.projects.unfinishedPlaces().filter(isUuid)
  const sweep = async (folder: string, why: string, removed: () => void) => {
    try {
      if (!(await removedBeforeStop(folder, stopping))) return
      removed()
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
    if (name.startsWith('.gone-') && isUuid(name.slice('.gone-'.length))) await sweep(realOs().paths.path.join(places, name), 'a place left part way through its removal', () => {})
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

export type SettleHost = Pick<SessionCore, 'emit' | 'meta' | 'starting' | 'store'> & { readonly worktreeRoot: string }

export type Settled = 'gone' | 'kept' | 'left'

type Release = <T>(projectId: string, during: () => Promise<T>) => Promise<T>

type SettleOps = { deleteProject: (id: string) => Promise<void>; release: Release; stopping: AbortSignal }

function foldersInUse(host: SettleHost): string[] {
  const stored = host.store.sessions.folders().flatMap((s) => (s.cwd && host.meta.has(s.id) ? [s.cwd] : []))
  return [...new Set([...stored, ...[...host.starting.values()].map((s) => s.cwd)])]
}

export const realFoldersInUse = (host: SettleHost): Promise<string[]> => Promise.all(foldersInUse(host).map(canonicalPathLater))

export async function settlePlace(host: SettleHost, ops: SettleOps, id: string, inUse?: readonly string[]): Promise<Settled> {
  const inProject = () => [...host.meta.values(), ...host.starting.values()].some((s) => s.projectId === id)
  if (inProject()) return 'left'
  const path = host.store.projects.listProjects().find((p) => p.id === id)?.path
  if (!path || !inPlaceFolder(host, id, path)) return 'left'
  const folder = canonicalPath(path)
  const holds = (real: readonly string[]) => real.some((used) => realOs().paths.inside(folder, used))
  const held = () => holds(foldersInUse(host).map(canonicalPath))
  const occupied = () => inProject() || held()
  if ((!inUse || holds(inUse)) && held()) return 'left'
  if (!host.store.projects.placeOf(id)) console.error(`[projects] settling ${path} as the place it was made as: an earlier build kept it as a project of this machine`)
  const work = realOs().files.existsSync(path) ? await workIn(path) : null
  if (work ? inProject() : occupied()) return 'left'
  if (work) {
    console.error(`[projects] kept the place ${path} for now: no session is in it any more, but it ${work}; it is settled again at the next start`)
    return 'kept'
  }
  const aside = goneFolder(host, id)
  return ops.release(id, async () => {
    if (realOs().files.existsSync(placeFolder(host, id))) {
      const move = await moveAside(placeFolder(host, id), aside, () => !occupied() && !ops.stopping.aborted, ops.stopping)
      if (!move) return 'left'
      if (!move.moved) {
        console.error(`[projects] the place ${placeFolder(host, id)} stays for now: it could not be moved (${errorMessage(move.error)})`)
        return 'kept'
      }
      if (occupied()) {
        const back = await moveAside(aside, placeFolder(host, id), () => true)
        if (back && !back.moved) console.error(`[projects] the place ${placeFolder(host, id)} is at ${aside} and could not be moved back (${errorMessage(back.error)})`)
        return 'left'
      }
    } else if (occupied()) return 'left'
    await ops.deleteProject(id)
    const removed = await removedBeforeStop(aside, ops.stopping)
    console.error(`[projects] removed the place ${placeFolder(host, id)}: no session is in it any more, and nothing in it was unsaved${removed ? '' : `; the rest of ${aside} goes at the next start`}`)
    return 'gone'
  })
}

const PLACE_MOVE_WAITS_MS: readonly number[] = [0, 2000, 4000]

export type MoveAside = { moved: true } | { moved: false; error: unknown }

export const moveAside = (from: string, to: string, mayTry: () => boolean, stopping?: AbortSignal, waits?: readonly number[]): Promise<MoveAside | null> =>
  whileHeld(() => realOs().files.promises.rename(from, to), mayTry, stopping, waits)

export async function whileHeld(op: () => Promise<void>, mayTry: () => boolean, stopping?: AbortSignal, waits: readonly number[] = PLACE_MOVE_WAITS_MS): Promise<MoveAside | null> {
  let error: unknown = null
  for (const ms of waits) {
    if (ms && !(await sleep(ms, stopping).then(() => true, () => false))) return null
    if (!mayTry()) return null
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

const goneFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string): string => realOs().paths.path.join(host.worktreeRoot, 'places', `.gone-${id}`)

async function workIn(path: string): Promise<string | null> {
  const uncommitted = uncommittedWork(await gitWorktreeDirty(path))
  if (uncommitted) return uncommitted
  const worktrees = await gitWorktreeList(path).catch(() => null)
  if (!worktrees) return 'may hold a worktree (it could not be told)'
  const other = worktrees.find((w) => !w.main && realOs().files.existsSync(w.path))
  if (other) return `has a worktree at ${other.path}`
  const unpublished = Number((await runGit(path, ['rev-list', '--count', '--all', '--not', '--remotes']).catch(() => '')).trim() || NaN)
  if (!Number.isFinite(unpublished)) return UNPUBLISHED_UNKNOWN
  return unpublished > 0 ? `has ${unpublished} commit${unpublished === 1 ? '' : 's'} that no remote has` : null
}

const placeFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string): string => realOs().paths.path.join(host.worktreeRoot, 'places', id)

const inPlaceFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string, path: string): boolean => isUuid(id) && realOs().paths.inside(canonicalPath(placeFolder(host, id)), canonicalPath(path))

export const isPlace = (host: Pick<PlaceHost, 'store' | 'worktreeRoot'>, project: { id: string; path: string }): boolean =>
  host.store.projects.placeOf(project.id) !== undefined || inPlaceFolder(host, project.id, project.path)
