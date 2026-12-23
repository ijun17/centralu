import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { RESERVED_APP_IDS, errorMessage } from '@cc/protocol'
import { leftUserApps, type LeftUserApp } from './external/discovery.js'
import { MANIFEST_FILE, type ExternalApps } from './external/runtime.js'
import type { Store } from '../dev-services/store.js'

export type AdoptionDeps = {
  rt: Pick<ExternalApps, 'carryAppState' | 'sweepCarryLeftovers'>
  dataRoot: string
  store: Store
  sessionsMoved(sessionIds: readonly string[], projectId: string): void
  changed(): void
}

export const ADOPTION_MARK = ['.centralu', 'adopted'] as const

function adoptionMark(dir: string): string | null {
  try {
    return readFileSync(join(dir, ...ADOPTION_MARK), 'utf8').trim() || null
  } catch {
    return null
  }
}

export function adoptedProjectOf(store: Pick<Store, 'adoption'>, appId: string): string | undefined {
  return store.adoption.adopted()[appId]?.projectId
}

const spelled = (path: string) => resolve(path).replace(/^[a-z]:/, (drive) => drive.toUpperCase())

export class UserAppAdoption {
  constructor(private readonly deps: AdoptionDeps) {}

  async run(): Promise<number> {
    try {
      this.deps.rt.sweepCarryLeftovers()
    } catch (e) {
      console.error(`[add-ons] could not sweep half copies an interrupted move left: ${errorMessage(e)}`)
    }
    let adopted = 0
    for (const app of this.waiting()) {
      try {
        if (app.error !== null) throw new Error(app.error)
        await this.adopt(app)
        adopted++
      } catch (e) {
        console.error(`[add-ons] could not make user-folder add-on ${app.appId} a project; it stays in ${app.dir} until the next start: ${errorMessage(e)}`)
      }
    }
    if (adopted > 0) this.deps.changed()
    return adopted
  }

  private waiting(): LeftUserApp[] {
    const records = this.deps.store.adoption.adopted()
    return leftUserApps(this.deps.dataRoot, RESERVED_APP_IDS).filter(({ appId, dir }) => {
      const record = records[appId]
      return !record || adoptionMark(dir) !== record.mark
    })
  }

  private async adopt(app: LeftUserApp): Promise<void> {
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
    const moved = this.deps.store.adoption.carry(app.appId, { path, name: basename(path), newId: projectId }, mark)
    this.deps.sessionsMoved(moved.sessions, moved.projectId)
    console.error(`[add-ons] user-folder add-on ${app.appId} is now the add-on of project ${moved.projectId} (${path})`)
  }
}
