import { randomUUID } from 'node:crypto'
import type { ProjectInfo } from '@cc/protocol'
import { errorMessage, gitSourceError } from '@cc/protocol'
import type { SessionCore } from '../sessions/port.js'
import type { ProjectRegistry } from './project-registry.js'
import { gitValidBranchName, gitWorktreeDirty, gitWorktreeList, uncommittedWork, UNPUBLISHED_UNKNOWN } from '../dev-services/git-worktree.js'
import { runGit } from '../dev-services/git-exec.js'
import { canonicalPath, isInside } from '../dev-services/path-guard.js'
import { rpcError } from '../kernel/rpc-error.js'
import { isUuid } from '../kernel/uuid.js'
import { realOs } from '../os/real.js'
import { shownRepository } from './project-clone.js'
import { makeProjectFolder, projectFolderTarget, type ProjectFolderTarget } from './project-folder.js'

/** What a place is made with: the host's store, its events and its worktrees folder */
export type PlaceHost = Pick<SessionCore, 'emit' | 'store'> & { readonly worktreeRoot: string }

/** What a hub asks a place of: its project, the address to clone, and the new branch */
export type PlaceSpec = { project: { id: string; name: string }; git: string; branch: string }

/**
 * A place (#2677, `places.make`): a new folder `<worktrees>/places/<id>/<project name>`, so the project reads as the hub's
 * by its folder's name, holding a clone of `git` (`clone`) on the new branch `branch`, registered trusted with its record of
 * the hub and project it was made from. The hub calls only for a project it trusts, and a linked machine is the person's
 * own device, so no card or trust step is asked here (owner 2026-12-12). A failure leaves nothing behind, and a host
 * stopped part way leaves it to the next start (`sweepUnfinishedPlaces`)
 */
export async function makePlace(
  host: PlaceHost,
  registry: Pick<ProjectRegistry, 'projectInfo'>,
  clone: (git: string, into: string, cwd: string) => Promise<void>,
  hub: { id: string; name: string },
  spec: PlaceSpec,
): Promise<ProjectInfo & { base: string }> {
  const urlError = gitSourceError(spec.git)
  if (urlError) throw rpcError(urlError)
  if (!(await gitValidBranchName(spec.branch))) throw rpcError(`"${spec.branch}" is not a branch name.`)
  const id = randomUUID()
  const parent = placeFolder(host, id)
  // Recorded before the folder is made, so a host that stops part way leaves its folder to the next start's sweep
  host.store.projects.beginPlace(id, { hub, project: spec.project })
  realOs().files.mkdirSync(parent, { recursive: true })
  let base: string
  let target: ProjectFolderTarget
  try {
    // The project's name as a folder name here (a name this machine cannot hold is refused); the folder it names is new
    target = projectFolderTarget({ name: spec.project.name, parent }, null)
    makeProjectFolder(target)
    console.error(`[projects] cloning ${shownRepository(spec.git)} into ${target.path} as a place of ${spec.project.name} on ${hub.name}`)
    await clone(spec.git, target.path, parent)
    base = `${(await runGit(target.path, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()} at ${(await runGit(target.path, ['rev-parse', '--short', 'HEAD'])).trim()}`
    // At the commit the clone checked out, so no file is written and none of the repository's programs is needed
    await runGit(target.path, ['switch', '--create', spec.branch])
    host.store.projects.addPlace({ id, path: target.path, name: spec.project.name }, { hub, project: spec.project })
  } catch (e) {
    dropPlace(host, id)
    console.error(`[projects] place in ${parent} not made, folder removed: ${errorMessage(e)}`)
    throw e
  }
  host.emit({ type: 'projects_changed', added: id })
  return { ...(await registry.projectInfo(id, target.path)), base }
}

/**
 * The places a host stopped while making (`unfinishedPlaces`), and those it stopped while removing (moved aside by
 * `settlePlace`), removed as this host starts, before any link can ask for a new one. A place whose project was deleted has
 * no record left, so its folder, the person's, is never among them
 */
export function sweepUnfinishedPlaces(host: PlaceHost): void {
  for (const id of host.store.projects.unfinishedPlaces()) {
    if (!isUuid(id)) continue
    dropPlace(host, id)
    console.error(`[projects] removed ${placeFolder(host, id)}: a place left part way`)
  }
  const places = realOs().paths.path.join(host.worktreeRoot, 'places')
  const aside = realOs().files.existsSync(places) ? realOs().files.readdirSync(places).filter((n) => n.startsWith('.gone-') && isUuid(n.slice('.gone-'.length))) : []
  for (const name of aside) {
    realOs().files.rmSync(realOs().paths.path.join(places, name), { recursive: true, force: true })
    console.error(`[projects] removed ${name} in ${places}: a place left part way through its removal`)
  }
}

/** What settling a place reaches: the live sessions and their folders, the place's record, and the worktrees folder it is in */
export type SettleHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & { readonly worktreeRoot: string }

/**
 * A place no live session is in any more (#2677 D2, owner 2026-12-12): removed when nothing in its clone could be lost
 * (`workIn`) and no session works in it, as an archived session's
 * worktree is (`WorktreeSessions`), but over the whole clone, which goes whole. Otherwise it is kept as this machine's own
 * project, its record let go, so it is drawn and named as any project here and keeps its trust. Any other project, a place a
 * session is still in, and one whose folder is not its own folder under the places folder, are left alone
 */
export async function settlePlace(host: SettleHost, deleteProject: (id: string) => Promise<void>, id: string): Promise<void> {
  const path = host.store.projects.placeOf(id) ? host.store.projects.listProjects().find((p) => p.id === id)?.path : undefined
  if (!path || !isUuid(id) || !isInside(canonicalPath(placeFolder(host, id)), canonicalPath(path))) return
  const folder = canonicalPath(path)
  const occupied = () =>
    [...host.meta.values()].some((s) => {
      const cwd = host.store.sessions.sessionCwd(s.id)
      return s.projectId === id || (!!cwd && isInside(folder, canonicalPath(cwd)))
    })
  if (occupied()) return
  // A folder already gone holds nothing
  const work = realOs().files.existsSync(path) ? await workIn(path) : null
  // Looked at again: a session may have been started in it while git was read
  if (occupied()) return
  if (work) {
    host.store.projects.forgetPlace(id)
    host.emit({ type: 'projects_changed' })
    console.error(`[projects] kept ${path} as a project of this machine: no session is in it any more, and it ${work}`)
    return
  }
  /*
   * Moved aside whole first: a removal stopped part way (a process still running in it) would leave a broken folder, while a
   * rename fails whole and leaves the place as it was, for the next start to try again. A folder already gone has nothing to move
   */
  const aside = goneFolder(host, id)
  if (realOs().files.existsSync(placeFolder(host, id))) {
    try {
      realOs().files.renameSync(placeFolder(host, id), aside)
    } catch (e) {
      console.error(`[projects] the place ${placeFolder(host, id)} stays for now: it could not be moved (${errorMessage(e)})`)
      return
    }
  }
  await deleteProject(id)
  realOs().files.rmSync(aside, { recursive: true, force: true })
  console.error(`[projects] removed the place ${placeFolder(host, id)}: no session is in it any more, and nothing in it was unsaved`)
}

/** Where a place is moved before it is removed (`settlePlace`); one a stopped host left is removed at the next start */
const goneFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string): string => realOs().paths.path.join(host.worktreeRoot, 'places', `.gone-${id}`)

/**
 * What in a place's clone would be lost with it, or null: uncommitted files, a worktree of it, or commits no remote has on
 * any ref or HEAD (a stash is one: while any entry is kept its newest is `refs/stash`). Not known is not safe
 */
async function workIn(path: string): Promise<string | null> {
  const uncommitted = uncommittedWork(await gitWorktreeDirty(path))
  if (uncommitted) return uncommitted
  // A worktree of the clone (a session started in the place with one) has its git inside it, so it would be orphaned
  const worktrees = await gitWorktreeList(path).catch(() => null)
  if (!worktrees) return 'may hold a worktree (it could not be told)'
  const other = worktrees.find((w) => !w.main && realOs().files.existsSync(w.path))
  if (other) return `has a worktree at ${other.path}`
  // HEAD and every ref, so a commit on a detached HEAD, a tag or the stash counts too
  const unpublished = Number((await runGit(path, ['rev-list', '--count', '--all', '--not', '--remotes']).catch(() => '')).trim() || NaN)
  if (!Number.isFinite(unpublished)) return UNPUBLISHED_UNKNOWN
  return unpublished > 0 ? `has ${unpublished} commit${unpublished === 1 ? '' : 's'} that no remote has` : null
}

const placeFolder = (host: Pick<PlaceHost, 'worktreeRoot'>, id: string): string => realOs().paths.path.join(host.worktreeRoot, 'places', id)

/** An unfinished place's folder and record: it held nothing before it was begun, and it has no project row */
function dropPlace(host: PlaceHost, id: string): void {
  realOs().files.rmSync(placeFolder(host, id), { recursive: true, force: true })
  host.store.projects.forgetPlace(id)
}
