import { z } from 'zod'
import { createListeners } from '@cc/common'
import { appKeyOf, parseAppKey } from '@cc/protocol'
import { readJsonList } from '../../kernel/json.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { MiniappIdent, UsedInChange, UsedInStore } from './port.js'

const LIST_PREFIX = 'used_in:'
const EMPTY_PREFIX = 'app_off:'

const insideProject = (miniapp: MiniappIdent): boolean => miniapp.projectId !== null && miniapp.root !== true
const ownProject = (miniapp: MiniappIdent): string[] => (miniapp.projectId === null ? [] : [miniapp.projectId])

export class UsedIn {
  private readonly listeners = createListeners<UsedInChange>((err) => console.error('[mini apps] a "Used in" listener failed:', err))

  constructor(private readonly settings: UsedInStore) {}

  projectsOf(miniapp: MiniappIdent): string[] {
    const key = appKeyOf(miniapp)
    if (this.settings.appSetting(EMPTY_PREFIX + key) === '1') return []
    const raw = this.settings.appSetting(LIST_PREFIX + key)
    return raw === null || insideProject(miniapp) ? ownProject(miniapp) : readJsonList(raw, z.string())
  }

  isOnFor(miniapp: MiniappIdent, projectId: string | null): boolean {
    return projectId !== null && this.projectsOf(miniapp).includes(projectId)
  }

  write(miniapp: MiniappIdent, projects: readonly string[]): void {
    const own = ownProject(miniapp)
    const next = [...new Set(projects)]
    if (insideProject(miniapp) && next.some((p) => !own.includes(p))) throw rpcError('A mini app inside a project can only be used in that project')
    const before = this.projectsOf(miniapp)
    this.store(appKeyOf(miniapp), next, own)
    const added = next.filter((p) => !before.includes(p))
    const removed = before.filter((p) => !next.includes(p))
    if (added.length + removed.length > 0) this.listeners.emit({ miniapp, added, removed })
  }

  setOff(miniapp: MiniappIdent, off: boolean): void {
    if (off) this.write(miniapp, [])
    else if (this.projectsOf(miniapp).length === 0) this.write(miniapp, ownProject(miniapp))
  }

  onChanged(listener: (change: UsedInChange) => void): () => void {
    return this.listeners.add(listener)
  }

  forgetProject(projectId: string): void {
    for (const prefix of [LIST_PREFIX, EMPTY_PREFIX]) {
      for (const key of this.settings.settingKeys(prefix)) {
        const miniapp = parseAppKey(key.slice(prefix.length))
        if (miniapp?.projectId === projectId) {
          if (prefix === LIST_PREFIX) this.write({ ...miniapp, root: true }, [])
          this.settings.deleteAppSetting(key)
        } else if (miniapp && prefix === LIST_PREFIX) {
          const rooted = { ...miniapp, root: true }
          const listed = this.projectsOf(rooted)
          if (listed.includes(projectId)) this.write(rooted, listed.filter((p) => p !== projectId))
        }
      }
    }
  }

  forgetProjectsNotIn(present: readonly string[]): void {
    const listed = this.settings.settingKeys(LIST_PREFIX).flatMap((key) => readJsonList(this.settings.appSetting(key), z.string()))
    for (const id of new Set(listed)) if (!present.includes(id)) this.forgetProject(id)
  }

  private store(key: string, projects: readonly string[], own: readonly string[]): void {
    const isDefault = projects.length === own.length && projects.every((p) => own.includes(p))
    if (projects.length === 0 && own.length > 0) this.settings.setAppSetting(EMPTY_PREFIX + key, '1')
    else this.settings.deleteAppSetting(EMPTY_PREFIX + key)
    if (projects.length === 0 || isDefault) this.settings.deleteAppSetting(LIST_PREFIX + key)
    else this.settings.setAppSetting(LIST_PREFIX + key, JSON.stringify(projects))
  }
}
