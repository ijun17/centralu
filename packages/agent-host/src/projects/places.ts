import { randomUUID } from 'node:crypto'
import type { ProjectInfo } from '@cc/protocol'
import { errorMessage, gitSourceError } from '@cc/protocol'
import type { SessionCore } from '../sessions/port.js'
import type { ProjectRegistry } from './project-registry.js'
import { gitValidBranchName } from '../dev-services/git-worktree.js'
import { runGit } from '../dev-services/git-exec.js'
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
 * The places a host stopped while making (`unfinishedPlaces`), removed as this host starts, before any link can ask for a
 * new one. A place whose project was deleted has no record left, so its folder, the person's, is never among them
 */
export function sweepUnfinishedPlaces(host: PlaceHost): void {
  for (const id of host.store.projects.unfinishedPlaces()) {
    if (!isUuid(id)) continue
    dropPlace(host, id)
    console.error(`[projects] removed ${placeFolder(host, id)}: a place left part way`)
  }
}

const placeFolder = (host: PlaceHost, id: string): string => realOs().paths.path.join(host.worktreeRoot, 'places', id)

/** An unfinished place's folder and record: it held nothing before it was begun, and it has no project row */
function dropPlace(host: PlaceHost, id: string): void {
  realOs().files.rmSync(placeFolder(host, id), { recursive: true, force: true })
  host.store.projects.forgetPlace(id)
}
