import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type { ExternalAppInfo } from '@cc/protocol'
import { MANIFEST_FILE, type ExternalApps } from './external/runtime.js'
import type { Store } from '../dev-services/store.js'
import { isMissing } from '../os/errors.js'
import type { AdoptedRecord } from '../dev-services/store/user-app-adoption.js'

export type AdoptionDeps = {
  rt: ExternalApps
  store: Store
  sessionsMoved(sessionIds: readonly string[], projectId: string): void
  changed(): void
  retryMs?: number
}

const GIVE_BACK_RETRIES = 5
const GIVE_BACK_RETRY_MS = 3000

export const ADOPTION_MARK = ['.centralu', 'adopted'] as const

function adoptionMark(dir: string): string | null {
  try {
    return readFileSync(join(dir, ...ADOPTION_MARK), 'utf8').trim() || null
  } catch {
    return null
  }
}

export function adoptedUserApp(store: Pick<Store, 'adoption'>, appId: string, dir: string): boolean {
  const record = store.adoption.adopted()[appId]
  return !!record && adoptionMark(dir) === record.mark
}

export function adoptedProjectOf(store: Pick<Store, 'adoption'>, appId: string): string | undefined {
  return store.adoption.adopted()[appId]?.projectId
}

const spelled = (path: string) => resolve(path).replace(/^[a-z]:/, (drive) => drive.toUpperCase())

export function atAdoptedFolder(path: string, dirs: readonly string[]): boolean {
  const fold = (p: string) => resolve(p).replace(/[A-Z]/g, (c) => c.toLowerCase())
  const here = fold(path)
  return dirs.some((dir) => here === fold(dir))
}

function folderMatcher(dir: string): ((kept: string) => boolean) | null {
  const fold = (path: string) => path.replace(/[A-Z]/g, (c) => c.toLowerCase())
  const real = realFolder(dir)
  if (real === null) return null
  const near = [fold(resolve(dir)), fold(real)]
  const within = (path: string) => near.some((n) => path === n || path.startsWith(n.endsWith(sep) ? n : n + sep))
  return (kept) => {
    const k = resolve(kept)
    if (within(fold(k)) || k.startsWith('\\\\')) return true
    const r = realFolder(k)
    return r === null || within(fold(r))
  }
}

function realFolder(path: string): string | null {
  const full = resolve(path)
  try {
    return realpathSync.native(full)
  } catch (e) {
    if (!isMissing(e)) return null
    const parent = dirname(full)
    if (parent === full) return null
    const up = realFolder(parent)
    return up === null ? null : join(up, basename(full))
  }
}

const RESOLVE_WAIT_MS = 2000

async function realFolderAsync(path: string): Promise<string | null> {
  const full = resolve(path)
  try {
    return await realpath(full)
  } catch (e) {
    if (!isMissing(e)) return null
    const parent = dirname(full)
    if (parent === full) return null
    const up = await realFolderAsync(parent)
    return up === null ? null : join(up, basename(full))
  }
}

function resolvedWithin(path: string): Promise<string | null> {
  return new Promise((done) => {
    const timer = setTimeout(() => done(null), RESOLVE_WAIT_MS)
    timer.unref?.()
    realFolderAsync(path).then(
      (r) => {
        clearTimeout(timer)
        done(r)
      },
      () => {
        clearTimeout(timer)
        done(null)
      },
    )
  })
}

async function standing(dir: string, kept: string): Promise<'same' | 'inside' | 'other' | 'unsure'> {
  const fold = (path: string) => path.replace(/[A-Z]/g, (c) => c.toLowerCase())
  const k = resolve(kept)
  if (k.startsWith('\\\\')) return 'unsure'
  const inside = (path: string, folder: string) => path.startsWith(folder.endsWith(sep) ? folder : folder + sep)
  const spelled = fold(resolve(dir))
  if (fold(k) === spelled) return 'same'
  if (inside(fold(k), spelled)) return 'inside'
  const [realDir, realKept] = await Promise.all([resolvedWithin(dir), resolvedWithin(k)])
  if (realDir === null || realKept === null) return 'unsure'
  const folded = fold(realKept)
  const root = fold(realDir)
  if (folded === root) return 'same'
  return inside(folded, root) || inside(folded, spelled) ? 'inside' : 'other'
}

export class UserAppAdoption {
  private running: Promise<number> | null = null
  private again = false
  private failed = new Set<string>()
  private said = new Map<string, string>()
  private swept = false
  private ready = false
  private readonly retries = new Map<string, number>()

  constructor(private readonly deps: AdoptionDeps) {}

  run(): Promise<number> {
    this.ready = true
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = this.adoptAll().finally(() => {
      this.running = null
      if (this.again) {
        this.again = false
        void this.run()
      }
    })
    return this.running
  }

  settle(): Promise<void> {
    if (!this.ready) return Promise.resolve()
    const prior = this.running
    return (prior ? prior.catch(() => 0).then(() => this.run()) : this.run()).then(
      () => undefined,
      (e: Error) => console.error(`[apps] giving back the folders of deleted projects failed: ${e.message}`),
    )
  }

  watch(): () => void {
    return this.deps.rt.onAppsChanged(() => {
      if (this.waiting().length > 0) void this.run()
    })
  }

  private waiting(): ExternalAppInfo[] {
    return this.deps.rt.list().filter((a) => {
      if (a.projectId !== null || a.machine || this.failed.has(a.appId) || !existsSync(join(a.dir, MANIFEST_FILE))) return false
      if (a.status !== 'invalid') return true
      if (this.said.get(a.appId) !== a.error) {
        this.said.set(a.appId, a.error ?? '')
        console.error(`[apps] user-folder app ${a.appId} stays in the user folder, not made a project: ${a.error ?? 'its manifest is invalid'}`)
      }
      return false
    })
  }

  private async adoptAll(): Promise<number> {
    if (!this.swept) {
      this.swept = true
      try {
        this.deps.rt.sweepCarryLeftovers()
      } catch (e) {
        console.error(`[apps] could not sweep half copies an interrupted move left: ${(e as Error).message}`)
      }
    }
    await this.giveBack()
    let adopted = 0
    for (const app of this.waiting()) {
      try {
        await this.adopt(app)
        adopted++
      } catch (e) {
        this.failed.add(app.appId)
        console.error(`[apps] could not make user-folder app ${app.appId} a project (${app.dir}); it stays in the user folder: ${(e as Error).message}`)
      }
    }
    if (adopted > 0) {
      this.deps.rt.refresh()
      this.deps.changed()
    }
    return adopted
  }

  private released(record: AdoptedRecord, dir: string): boolean {
    const projects = this.deps.store.projects.listProjects()
    if (projects.some((p) => p.id === record.projectId) || this.deps.store.trash.holdsProject(record.projectId)) return false
    const here = folderMatcher(dir)
    if (!here) return false
    return !projects.some((p) => here(p.path)) && !this.deps.store.trash.trashedProjectPaths().some(here)
  }

  async outlook(projectId: string): Promise<'stays' | 'may_move' | 'around_may_move' | 'unsure'> {
    const projects = this.deps.store.projects.listProjects()
    const project = projects.find((p) => p.id === projectId)
    if (!project) return 'stays'
    for (const [appId, record] of Object.entries(this.deps.store.adoption.adopted())) {
      const dir = this.deps.rt.userAppDir(appId)
      if (adoptionMark(dir) !== record.mark) continue
      if (record.projectId === projectId) return 'may_move'
      if (projects.some((p) => p.id === record.projectId)) continue
      const where = await standing(dir, project.path)
      if (where === 'other') continue
      return where === 'same' ? 'may_move' : where === 'inside' ? 'around_may_move' : 'unsure'
    }
    return 'stays'
  }

  private async giveBack(): Promise<void> {
    let records: [string, AdoptedRecord][] = []
    try {
      records = Object.entries(this.deps.store.adoption.adopted())
    } catch (e) {
      console.error(`[apps] could not read which folders became projects: ${(e as Error).message}`)
      return
    }
    for (const [appId, record] of records) {
      const dir = this.deps.rt.userAppDir(appId)
      try {
        if (!this.released(record, dir)) continue
        await this.deps.rt.projectStopped(record.projectId)
        if (!this.released(record, dir)) continue
        if (existsSync(dir) && adoptionMark(dir) !== record.mark) continue
        const to = this.deps.rt.returnAdoptedApp(record.projectId, appId)
        this.deps.store.adoption.forget(appId, record.mark)
        this.retries.delete(appId)
        console.error(`[apps] deleted project ${record.projectId} gave back user-folder app ${appId}${to ? `: its folder is in ${to}` : ''}`)
      } catch (e) {
        const tries = (this.retries.get(appId) ?? 0) + 1
        this.retries.set(appId, tries)
        const again = tries <= GIVE_BACK_RETRIES
        console.error(`[apps] deleted project ${record.projectId} could not give back user-folder app ${appId} yet${again ? '' : ' (tried again at the next start)'}: ${(e as Error).message}`)
        if (again) setTimeout(() => void this.settle(), this.deps.retryMs ?? GIVE_BACK_RETRY_MS).unref()
      }
    }
  }

  private async adopt(app: ExternalAppInfo): Promise<void> {
    const path = spelled(app.dir)
    let projectId = this.deps.store.projects.findProjectByPath(path)?.id ?? randomUUID()
    for (;;) {
      await this.deps.rt.carryAppState({ projectId: null, appId: app.appId }, { projectId, appId: app.appId })
      if (!existsSync(join(app.dir, MANIFEST_FILE))) throw new Error('its folder was removed while its files were carried')
      const now = this.deps.store.projects.findProjectByPath(path)?.id
      if (!now || now === projectId) break
      projectId = now
    }
    const mark = randomUUID()
    mkdirSync(join(app.dir, ADOPTION_MARK[0]), { recursive: true })
    writeFileSync(join(app.dir, ...ADOPTION_MARK), `${mark}\n`)
    this.retries.delete(app.appId)
    const moved = this.deps.store.adoption.carry(app.appId, { path, name: basename(path), newId: projectId }, mark)
    this.deps.sessionsMoved(moved.sessions, moved.projectId)
    console.error(`[apps] user-folder app ${app.appId} is now the app of project ${moved.projectId} (${path})`)
  }
}
