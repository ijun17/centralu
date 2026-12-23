import { z } from 'zod'
import { createListeners } from '@cc/common'
import { appKeyOf, parseAppKey } from '@cc/protocol'
import { readJsonList } from '../../kernel/json.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { AddonIdent, UsedInChange, UsedInStore } from './port.js'

const LIST_PREFIX = 'used_in:'
const EMPTY_PREFIX = 'app_off:'

const insideProject = (addon: AddonIdent): boolean => addon.projectId !== null && addon.root !== true
const ownProject = (addon: AddonIdent): string[] => (addon.projectId === null ? [] : [addon.projectId])

export class UsedIn {
  private readonly listeners = createListeners<UsedInChange>((err) => console.error('[addons] a "Used in" listener failed:', err))

  constructor(private readonly settings: UsedInStore) {}

  projectsOf(addon: AddonIdent): string[] {
    const key = appKeyOf(addon)
    if (this.settings.appSetting(EMPTY_PREFIX + key) === '1') return []
    const raw = this.settings.appSetting(LIST_PREFIX + key)
    return raw === null || insideProject(addon) ? ownProject(addon) : readJsonList(raw, z.string())
  }

  isOnFor(addon: AddonIdent, projectId: string | null): boolean {
    return projectId !== null && this.projectsOf(addon).includes(projectId)
  }

  write(addon: AddonIdent, projects: readonly string[]): void {
    const own = ownProject(addon)
    const next = [...new Set(projects)]
    if (insideProject(addon) && next.some((p) => !own.includes(p))) throw rpcError('An add-on inside a project can only be used in that project')
    const before = this.projectsOf(addon)
    this.store(appKeyOf(addon), next, own)
    const added = next.filter((p) => !before.includes(p))
    const removed = before.filter((p) => !next.includes(p))
    if (added.length + removed.length > 0) this.listeners.emit({ addon, added, removed })
  }

  setOff(addon: AddonIdent, off: boolean): void {
    if (off) this.write(addon, [])
    else if (this.projectsOf(addon).length === 0) this.write(addon, ownProject(addon))
  }

  onChanged(listener: (change: UsedInChange) => void): () => void {
    return this.listeners.add(listener)
  }

  forgetProject(projectId: string): void {
    for (const prefix of [LIST_PREFIX, EMPTY_PREFIX]) {
      for (const key of this.settings.settingKeys(prefix)) {
        const addon = parseAppKey(key.slice(prefix.length))
        if (addon?.projectId === projectId) {
          if (prefix === LIST_PREFIX) this.write({ ...addon, root: true }, [])
          this.settings.deleteAppSetting(key)
        } else if (addon && prefix === LIST_PREFIX) {
          const rooted = { ...addon, root: true }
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
