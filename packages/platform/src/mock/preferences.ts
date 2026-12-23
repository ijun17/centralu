import type { UiPreferences, UiPreferencesPatch } from '@cc/protocol/client'
import { isRecord, parseUiPreferences, readAutoCompact, readNotifyPolicy } from '@cc/protocol/client'
import type { HostCalls, WorkspaceSnapshot } from '../ports/index.js'
import { readStored, writeStored } from './stored.js'
import type { Emit } from './event-bus.js'

export class PreferencesMock {
  constructor(private readonly emit: Emit) {}

  workspaceSnapshot: WorkspaceSnapshot | null = null

  readonly workspace: HostCalls['workspace'] = {
    save: async ({ layout }) => {
      this.workspaceSnapshot = layout
      writeStored('cc-mock-workspace', layout)
    },
    load: async () => {
      if (this.workspaceSnapshot) return this.workspaceSnapshot
      const stored = readStored('cc-mock-workspace')
      return isRecord(stored) ? stored : null
    },
  }

  uiPrefs: UiPreferences = parseUiPreferences(undefined)

  readonly prefs: HostCalls['prefs'] = {
    get: async () => {
      const kept = readStored('cc-mock-prefs')
      if (kept !== undefined) this.uiPrefs = parseUiPreferences(kept)
      if (this.uiPrefs.notifyPolicy === undefined) {
        const snapshot: unknown = await this.workspace.load()
        const carried = readNotifyPolicy(isRecord(snapshot) ? snapshot.notifyPolicy : undefined)
        this.write({ notifyPolicy: carried })
      }
      return { ...this.uiPrefs }
    },
    set: async ({ patch }) => {
      this.write(patch)
      if (Object.keys(patch).length) this.emit({ type: 'prefs_changed' })
      return { ...this.uiPrefs }
    },
  }

  private write(patch: UiPreferencesPatch): void {
    const notifyPolicy = patch.notifyPolicy ? { ...(this.uiPrefs.notifyPolicy ?? readNotifyPolicy(undefined)), ...patch.notifyPolicy } : undefined
    const autoCompact = patch.autoCompact ? { ...readAutoCompact(this.uiPrefs.autoCompact), ...patch.autoCompact } : undefined
    this.uiPrefs = parseUiPreferences({ ...this.uiPrefs, ...patch, ...(notifyPolicy ? { notifyPolicy } : {}), ...(autoCompact ? { autoCompact } : {}) })
    writeStored('cc-mock-prefs', this.uiPrefs)
  }
}
