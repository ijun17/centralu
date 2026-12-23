import { randomUUID } from 'node:crypto'
import { RESERVED_APP_IDS, errorMessage, type MiniappInfo } from '@cc/protocol'
import { leftUserMiniapps, type LeftUserMiniapp } from './found/discovery.js'
import { hasManifest, type Miniapps } from './runtime/runtime.js'
import type { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'

const {
  files,
  paths: { path: host },
} = realOs()

export type AdoptionDeps = {
  rt: Pick<Miniapps, 'carryAppState' | 'sweepCarryLeftovers' | 'resumeAdopted' | 'listUnplaced'>
  dataRoot: string
  store: Store
  sessionsMoved(sessionIds: readonly string[], projectId: string): void
  changed(): void
}

export const ADOPTION_MARK = ['.centralu', 'adopted'] as const

function adoptionMark(dir: string): string | null {
  try {
    return files.readFileSync(host.join(dir, ...ADOPTION_MARK), 'utf8').trim() || null
  } catch {
    return null
  }
}

export function adoptedProjectOf(store: Pick<Store, 'adoption'>, appId: string): string | undefined {
  return store.adoption.adopted()[appId]?.projectId
}

const unplacedInfo = ({ appId, dir }: LeftUserMiniapp, why: string): MiniappInfo => ({
  appId,
  projectId: null,
  dir,
  name: null,
  version: null,
  description: null,
  home: null,
  trusted: true,
  status: 'invalid',
  error: `${why}\nIt is in ${dir} and belongs to no project yet. Centralu tries to make it a project each time it starts.`,
  warnings: [],
})

const spelled = (path: string) => host.resolve(path).replace(/^[a-z]:/, (drive) => drive.toUpperCase())

export class UserMiniappAdoption {
  constructor(private readonly deps: AdoptionDeps) {}

  async run(): Promise<number> {
    try {
      this.deps.rt.sweepCarryLeftovers()
    } catch (e) {
      console.error(`[mini apps] could not sweep half copies an interrupted move left: ${errorMessage(e)}`)
    }
    let adopted = 0
    const left: MiniappInfo[] = []
    for (const app of this.waiting()) {
      try {
        if (app.error !== null) throw new Error(app.error)
        await this.adopt(app)
        adopted++
      } catch (e) {
        left.push(unplacedInfo(app, errorMessage(e)))
        console.error(`[mini apps] could not make user-folder mini app ${app.appId} a project; it stays in ${app.dir} until the next start: ${errorMessage(e)}`)
      }
    }
    this.deps.rt.listUnplaced(left)
    if (adopted > 0) {
      this.deps.rt.resumeAdopted()
      this.deps.changed()
    }
    return adopted
  }

  private waiting(): LeftUserMiniapp[] {
    const records = this.deps.store.adoption.adopted()
    return leftUserMiniapps(this.deps.dataRoot, RESERVED_APP_IDS).filter(({ appId, dir }) => {
      const record = records[appId]
      if (!record || adoptionMark(dir) !== record.mark) return true
      if (!this.deps.store.projects.findProjectByPath(spelled(dir)))
        console.error(`[mini apps] ${appId} was moved out of the user folder before and its project is gone; its folder ${dir} and its data ${host.join(this.deps.dataRoot, 'app-data', record.projectId, appId)} stay`)
      return false
    })
  }

  private async adopt(app: LeftUserMiniapp): Promise<void> {
    const path = spelled(app.dir)
    let projectId = this.deps.store.projects.findProjectByPath(path)?.id ?? randomUUID()
    for (;;) {
      await this.deps.rt.carryAppState({ projectId: null, appId: app.appId }, { projectId, appId: app.appId })
      if (!hasManifest(app.dir)) throw new Error('its folder was removed while its files were carried')
      const now = this.deps.store.projects.findProjectByPath(path)?.id
      if (!now || now === projectId) break
      projectId = now
    }
    const mark = randomUUID()
    files.mkdirSync(host.join(app.dir, ADOPTION_MARK[0]), { recursive: true })
    files.writeFileSync(host.join(app.dir, ...ADOPTION_MARK), `${mark}\n`)
    const moved = this.deps.store.adoption.carry(app.appId, { path, name: host.basename(path), newId: projectId }, mark)
    this.deps.sessionsMoved(moved.sessions, moved.projectId)
    console.error(`[mini apps] user-folder mini app ${app.appId} is now the mini app of project ${moved.projectId} (${path})`)
  }
}
