import { z } from 'zod'
import { createListeners } from '@cc/common'
import { appKeyOf, parseAppKey } from '@cc/protocol'
import { readJsonList } from '../../kernel/json.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { MiniappIdent, UsedInChange, UsedInStore } from './port.js'

const LIST_PREFIX = 'used_in:'
const OFF_PREFIX = 'miniapp_off:'

const insideProject = (miniapp: MiniappIdent): boolean => miniapp.projectId !== null && miniapp.root !== true
const ownProject = (miniapp: MiniappIdent): string[] => (miniapp.projectId === null ? [] : [miniapp.projectId])

const sameProjects = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((p) => b.includes(p))

export class UsedIn {
  private readonly listeners = createListeners<UsedInChange>((err) => console.error('[mini apps] a "Used in" listener failed:', err))

  constructor(private readonly settings: UsedInStore) {}

  projectsOf(miniapp: MiniappIdent): string[] {
    const raw = this.settings.appSetting(LIST_PREFIX + appKeyOf(miniapp))
    if (raw === null) return ownProject(miniapp)
    const listed = readJsonList(raw, z.string())
    return insideProject(miniapp) && listed.length > 0 ? ownProject(miniapp) : listed
  }

  isOff(miniapp: MiniappIdent): boolean {
    return this.settings.appSetting(OFF_PREFIX + appKeyOf(miniapp)) === '1'
  }

  isOnFor(miniapp: MiniappIdent, projectId: string | null): boolean {
    return projectId !== null && !this.isOff(miniapp) && this.projectsOf(miniapp).includes(projectId)
  }

  write(miniapp: MiniappIdent, projects: readonly string[]): void {
    const own = ownProject(miniapp)
    const next = [...new Set(projects)]
    if (insideProject(miniapp) && next.some((p) => !own.includes(p))) throw rpcError('A mini app inside a project can only be used in that project')
    this.change(miniapp, () => {
      const key = LIST_PREFIX + appKeyOf(miniapp)
      if (sameProjects(next, own)) this.settings.deleteAppSetting(key)
      else this.settings.setAppSetting(key, JSON.stringify(next))
    })
  }

  setOff(miniapp: MiniappIdent, off: boolean): void {
    this.change(miniapp, () => {
      const key = OFF_PREFIX + appKeyOf(miniapp)
      if (off) this.settings.setAppSetting(key, '1')
      else this.settings.deleteAppSetting(key)
    })
  }

  onChanged(listener: (change: UsedInChange) => void): () => void {
    return this.listeners.add(listener)
  }

  forgetProject(projectId: string): void {
    for (const prefix of [LIST_PREFIX, OFF_PREFIX]) {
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

  private change(miniapp: MiniappIdent, store: () => void): void {
    const read = () => ({ off: this.isOff(miniapp), projects: this.projectsOf(miniapp) })
    const was = read()
    store()
    const now = read()
    if (was.off === now.off && sameProjects(was.projects, now.projects)) return
    const before = was.off ? [] : was.projects
    const after = now.off ? [] : now.projects
    this.listeners.emit({ miniapp, added: after.filter((p) => !before.includes(p)), removed: before.filter((p) => !after.includes(p)) })
  }
}
