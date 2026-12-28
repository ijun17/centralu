import type { SessionCore, SessionEvents } from '../sessions/port.js'
import type { SessionCards } from '../sessions/cards/index.js'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, resolve } from 'node:path'
import type { GitSource, PresetAction, ProjectInfo, RpcResult } from '@cc/protocol'
import type { ProjectRegistry } from './project-registry.js'
import { errorMessage, gitSourceError, projectAddQuestion, repoNameOf } from '@cc/protocol'
import type { AcrossRefusal, LinkedSessions } from '../kernel/linked-sessions.js'
import { removeData } from '../dev-services/data-folder.js'
import { gitOriginUrl, isRepo } from '../dev-services/git.js'
import { later } from '../kernel/later.js'
import { gitValidBranchName } from '../dev-services/git-worktree.js'
import { cloneInto, shownRepository } from './project-clone.js'
import { canonicalPath, folderMissing, insideOneOf } from '../dev-services/path-guard.js'
import { makeProjectFolder, projectFolderTarget, type ProjectFolderTarget } from './project-folder.js'
import { familyOf, traitsFor } from '../os.js'
import { expandHome } from '../os/rules.js'
import { rpcError } from '../kernel/rpc-error.js'
import { makePlace, type PlaceSpec } from './places.js'

export type FolderRefused = { where: string; why: 'missing' | 'file' } | { where: string; why: 'project'; project: { name: string; id: string } }

export type ProjectCreationTexts = {
  folderRefused(fact: FolderRefused): string
  folderChanged(fact: FolderRefused): string
  projectCard(decision: 'deny' | null, nothing: 'added' | 'made'): string
  cloning(git: string, where: string): string
  notDone(nothing: 'added' | 'made', error: string): string
  noMachineLinked(nothing: 'added' | 'made'): string
  noMachineNamed(named: string, nothing: 'added' | 'made'): string
}

export type ProjectCreationHost = Pick<SessionCore, 'emit' | 'store'> & Pick<SessionEvents, 'onEvent'> & {
  readonly hostCards: Pick<SessionCards['hostCards'], 'askHost'>
  readonly creationTexts: ProjectCreationTexts
  readonly linkedReader: LinkedSessions | null
  readonly worktreeRoot: string
}

export type FolderFacts = RpcResult<'projects.inspect'>

export type ProjectMade = { ok: true; projectId: string; name: string; path: string; machine?: string } | { ok: false; error: string } | AcrossRefusal

export type FolderAdded = { ok: true; projectId: string; name: string; path: string; machine?: string } | { ok: false; error: string } | AcrossRefusal

export class ProjectCreation {
  constructor(
    private readonly host: ProjectCreationHost,
    private readonly registry: Pick<ProjectRegistry, 'projectInfo' | 'requireProject'>,
  ) {}

  async addProject(path: string, opts: { trusted?: boolean } = {}): Promise<ProjectInfo> {
    const { spelled, existing } = this.folderAt(path)
    const at = existing?.path ?? spelled
    const id = existing?.id ?? randomUUID()
    this.host.store.projects.addProject({ id, path: at, name: basename(at), ...(opts.trusted ? { trusted: true } : {}) })
    return this.registry.projectInfo(id, at)
  }

  private folderAt(path: string): { spelled: string; existing: { id: string; path: string } | undefined } {
    if (!existsSync(path) || !statSync(path).isDirectory()) {
      throw rpcError(`Directory not found: ${path}`)
    }
    const spelled = resolve(path).replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    return { spelled, existing: this.projectAt(spelled) }
  }

  async moveToFolder(projectId: string, path: string): Promise<{ from: string; to: string }> {
    const from = this.registry.requireProject(projectId).path
    const missing = await folderMissing(from)
    const project = this.registry.requireProject(projectId)
    if (!missing || project.path !== from) throw rpcError(`The folder of ${project.name} is there again: ${project.path}`)
    const { spelled, existing } = this.folderAt(path)
    if (existing && existing.id !== projectId) throw rpcError(`${spelled} is already the project ${this.registry.requireProject(existing.id).name}`)
    this.host.store.projects.setProjectFolder(projectId, from, { path: spelled, name: basename(spelled) })
    return { from, to: spelled }
  }

  async inspectFolder(given: string): Promise<FolderFacts> {
    const typed = given.trim()
    const expanded = expandHome(typed, homedir(), familyOf()) ?? typed
    if (!expanded || !isAbsolute(expanded)) throw rpcError(`Give the folder's full path: ${JSON.stringify(given)} is not one`)
    const path = resolve(expanded).replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    let found: ReturnType<typeof statSync> | null
    try {
      found = statSync(path)
    } catch {
      found = null
    }
    const folder = found?.isDirectory() === true
    const git = folder ? await isRepo(path).catch(() => false) : false
    const origin = git ? await gitOriginUrl(path) : null
    const kept = folder ? this.projectAt(path) : undefined
    const project = kept ? { id: kept.id, name: this.host.store.projects.listProjects().find((p) => p.id === kept.id)?.name ?? basename(kept.path) } : null
    return { path, exists: found !== null, folder, git, origin, project }
  }

  async addFolderAsked(sessionId: string, path: string, signal?: AbortSignal): Promise<FolderAdded> {
    try {
      const facts = await this.inspectFolder(path)
      const before = folderRefusal(facts)
      const refused = before ? this.host.creationTexts.folderRefused(before) : await this.askFolderAdd(sessionId, facts, undefined, signal)
      if (refused) return { ok: false, error: refused }
      const changed = folderRefusal(await this.inspectFolder(facts.path))
      if (changed) return { ok: false, error: this.host.creationTexts.folderChanged(changed) }
      const info = await this.addProject(facts.path)
      this.host.emit({ type: 'projects_changed', added: info.id })
      return { ok: true, projectId: info.id, name: info.name, path: info.path }
    } catch (e) {
      return { ok: false, error: this.host.creationTexts.notDone('added', errorMessage(e)) }
    }
  }

  async addFolderOnMachine(sessionId: string, reader: LinkedSessions, machine: { id: string; name: string }, path: string, signal?: AbortSignal): Promise<FolderAdded> {
    const read = await reader.inspectFolder(machine.id, path)
    if (!read.ok) return read
    const before = folderRefusal(read.facts, machine.name)
    const refused = before ? this.host.creationTexts.folderRefused(before) : await this.askFolderAdd(sessionId, read.facts, machine.name, signal)
    if (refused) return { ok: false, error: refused }
    const again = await reader.inspectFolder(machine.id, read.facts.path)
    if (!again.ok) return again
    const changed = folderRefusal(again.facts, machine.name)
    if (changed) return { ok: false, error: this.host.creationTexts.folderChanged(changed) }
    const added = await reader.addProject(machine.id, read.facts.path)
    if (!added.ok) return added
    this.host.emit({ type: 'projects_changed', added: added.projectId })
    return { ...added, machine: machine.name }
  }

  private async askFolderAdd(sessionId: string, facts: FolderFacts, machine: string | undefined, signal?: AbortSignal): Promise<string | null> {
    const card = { name: folderName(facts.path), path: facts.path, ...(machine ? { machine } : {}), exists: facts.exists, folder: facts.folder, git: facts.git, origin: facts.origin }
    const decision = await this.host.hostCards.askHost(sessionId, { kind: 'project_add', ...card, text: projectAddQuestion(card) }, signal)
    return decision === 'deny' || decision === null ? this.host.creationTexts.projectCard(decision, 'added') : null
  }

  private projectAt(path: string): { id: string; path: string } | undefined {
    const exact = this.host.store.projects.findProjectByPath(path)
    if (exact) return { id: exact.id, path }
    const kept = this.host.store.projects.listProjects()
    if (!traitsFor().foldsPathCase) return kept.find((p) => resolve(p.path) === path)
    const ascii = (p: string) => p.replace(/[A-Z]/g, (c) => c.toLowerCase())
    const real = canonicalPath(path)
    const near = new Set([ascii(path), ascii(real)])
    return kept.find((p) => {
      const spelled = resolve(p.path)
      if (!near.has(ascii(spelled)) && !spelled.includes('~')) return false
      if (spelled.startsWith('\\\\')) return ascii(spelled) === ascii(real)
      try {
        return realpathSync.native(spelled) === real
      } catch {
        return ascii(spelled) === ascii(real)
      }
    })
  }

  private insideUntrusted(path: string): boolean | undefined {
    const untrusted = this.host.store.projects.projectRoots().filter((p) => !p.trusted)
    if (insideOneOf(untrusted.map((p) => p.path), path)) return true
    const shareMayNameOne = untrusted.length > 0 && canonicalPath(path).startsWith('\\\\')
    return shareMayNameOne ? undefined : false
  }

  readonly home = later<() => string>("a new project's default folder")

  private projectsHome(): string {
    const home = this.home.peek()
    if (!home) throw rpcError('This host has no default location for a new project — give a parent folder')
    return home()
  }

  private async newProjectTarget(name: string, parent?: string, source?: GitSource): Promise<ProjectFolderTarget> {
    if (source) {
      const urlError = gitSourceError(source.git)
      if (urlError) throw rpcError(urlError)
      if (source.branch !== undefined && !(await gitValidBranchName(source.branch))) {
        throw rpcError(`"${source.branch}" is not a branch name.`)
      }
    }
    const folder = name.trim() || (source ? repoNameOf(source.git) : '')
    if (!folder && source) throw rpcError('The repository address gives no name for the folder — give one.')
    return projectFolderTarget({ name: folder, parent }, parent?.trim() ? null : this.projectsHome())
  }

  async projectCreatePreview(name: string, parent?: string, source?: GitSource): Promise<RpcResult<'projects.createPreview'>> {
    const given = parent?.trim()
    const location = given || this.projectsHome()
    if (!name.trim() && !source?.git.trim()) return { parent: location, path: null, error: null }
    try {
      const t = await this.newProjectTarget(name, given, source)
      return { parent: t.parent, path: t.path, error: null, insideUntrusted: this.insideUntrusted(t.path) }
    } catch (e) {
      return { parent: location, path: null, error: errorMessage(e) }
    }
  }

  async createProject(name: string, parent?: string, source?: GitSource, fill?: (path: string) => void): Promise<ProjectInfo> {
    const target = await this.newProjectTarget(name, parent, source)
    makeProjectFolder(target)
    await this.filledOrRemoved(target.path, async () => {
      if (source) {
        console.error(`[projects] cloning ${shownRepository(source.git)}${source.branch ? ` (${source.branch})` : ''} into ${target.path}`)
        await cloneInto(source.git, target.path, target.parent, source.branch)
      }
      fill?.(target.path)
    })
    console.error(`[projects] made ${target.path}`)
    const info = await this.addProject(target.path, { trusted: !source })
    this.host.emit({ type: 'projects_changed' })
    return info
  }

  private readonly filling = new Set<Promise<void>>()

  async filled(): Promise<void> {
    await Promise.allSettled(this.filling)
  }

  private filledOrRemoved(path: string, fill: () => Promise<void>): Promise<void> {
    const run = fill()
      .catch(async (e: unknown) => {
        await removeData(path)
        console.error(`[projects] ${path} was not filled, folder removed: ${errorMessage(e)}`)
        throw e
      })
      .finally(() => this.filling.delete(run))
    this.filling.add(run)
    return run
  }

  clonePlace: (git: string, into: string, cwd: string) => Promise<void> = cloneInto

  makePlace(hub: { id: string; name: string }, spec: PlaceSpec): Promise<ProjectInfo & { base: string }> {
    return makePlace(this.host, this.registry, this.clonePlace, hub, spec)
  }

  private placed<T>(
    named: string | undefined,
    nothing: 'added' | 'made',
    there: (reader: LinkedSessions, machine: { id: string; name: string }) => Promise<T>,
    here: () => Promise<T>,
  ): Promise<T | { ok: false; error: string }> {
    if (!named?.trim() || /^this computer$/i.test(named.trim())) return here()
    const reader = this.host.linkedReader
    if (!reader) return Promise.resolve({ ok: false, error: this.host.creationTexts.noMachineLinked(nothing) })
    const machine = reader.machineNamed(named)
    return machine ? there(reader, machine) : Promise.resolve({ ok: false, error: this.host.creationTexts.noMachineNamed(named, nothing) })
  }

  createProjectWhere(callerId: string, spec: { name: string; parent?: string; source?: GitSource; machine?: string }, signal?: AbortSignal): Promise<ProjectMade> {
    const what = { name: spec.name, parent: spec.parent, source: spec.source }
    return this.placed<ProjectMade>(
      spec.machine,
      'made',
      (reader, machine) => this.createProjectOnMachine(callerId, reader, machine, what, signal),
      () => this.createProjectAsked(callerId, what, signal),
    )
  }

  addFolderWhere(callerId: string, spec: { path: string; machine?: string }, signal?: AbortSignal): Promise<FolderAdded> {
    return this.placed<FolderAdded>(
      spec.machine,
      'added',
      (reader, machine) => this.addFolderOnMachine(callerId, reader, machine, spec.path, signal),
      () => this.addFolderAsked(callerId, spec.path, signal),
    )
  }

  async createProjectAsked(
    sessionId: string,
    spec: { name: string; parent?: string; source?: GitSource },
    signal?: AbortSignal,
  ): Promise<{ ok: true; projectId: string; name: string; path: string } | { ok: false; error: string }> {
    let target: ProjectFolderTarget
    try {
      target = await this.newProjectTarget(spec.name, spec.parent, spec.source)
    } catch (e) {
      return { ok: false, error: this.host.creationTexts.notDone('made', errorMessage(e)) }
    }
    const refused = await this.askToMake(sessionId, { name: target.name, path: target.path, insideUntrusted: this.insideUntrusted(target.path) }, spec, target.path, signal)
    if (refused) return { ok: false, error: refused }
    try {
      const info = await this.createProject(target.name, spec.parent, spec.source)
      return { ok: true, projectId: info.id, name: info.name, path: info.path }
    } catch (e) {
      return { ok: false, error: this.host.creationTexts.notDone('made', errorMessage(e)) }
    }
  }

  async createProjectOnMachine(
    sessionId: string,
    reader: LinkedSessions,
    machine: { id: string; name: string },
    spec: { name: string; parent?: string; source?: GitSource },
    signal?: AbortSignal,
  ): Promise<{ ok: true; projectId: string; name: string; path: string; machine: string } | { ok: false; error: string } | AcrossRefusal> {
    const preview = await reader.previewProject(machine.id, spec)
    if (!preview.ok) return 'error' in preview ? { ok: false, error: this.host.creationTexts.notDone('made', preview.error) } : preview
    const refused = await this.askToMake(sessionId, { ...preview, machine: machine.name }, spec, `${preview.path} on ${machine.name}`, signal)
    if (refused) return { ok: false, error: refused }
    const made = await reader.createProject(machine.id, spec)
    return made.ok ? { ...made, machine: machine.name } : made
  }

  private async askToMake(
    sessionId: string,
    card: { name: string; path: string; machine?: string; insideUntrusted?: boolean },
    spec: { parent?: string; source?: GitSource },
    where: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const ask = cardFor(spec, card.insideUntrusted)
    if (!ask) return null
    const { source } = spec
    const decision = await this.host.hostCards.askHost(sessionId, { kind: 'project_create', name: card.name, path: card.path, ...(source ? { source } : {}), ...(card.machine ? { machine: card.machine } : {}) }, signal, ask)
    if (decision === 'deny' || decision === null) return this.host.creationTexts.projectCard(decision, 'made')
    if (source) this.host.onEvent({ type: 'notice', sessionId, level: 'info', from: 'Centralu', label: 'cloning', text: this.host.creationTexts.cloning(source.git, where) })
    return null
  }
}

function cardFor(spec: { parent?: string; source?: GitSource }, insideUntrusted: boolean | undefined): { action?: PresetAction } | null {
  if (spec.source) return { action: 'cloneProject' }
  if (insideUntrusted) return {}
  if (!spec.parent?.trim()) return null
  return insideUntrusted === undefined ? {} : { action: 'projectInFolder' }
}

function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

function folderRefusal(facts: FolderFacts, machine?: string): FolderRefused | null {
  const where = machine ? `${facts.path} on ${machine}` : facts.path
  if (!facts.exists) return { where, why: 'missing' }
  if (!facts.folder) return { where, why: 'file' }
  if (facts.project) return { where, why: 'project', project: facts.project }
  return null
}
