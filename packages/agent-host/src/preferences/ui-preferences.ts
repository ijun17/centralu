import type { AutoCompact, NormalizedEvent, UiPreferences, UiPreferencesPatch } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import { HubSettingsStamp, MIN_NUDGE_SECOND, MIN_NUDGE_SHARE, NUDGE_MARGIN, parseUiPreferences, readAutoCompact, readAutoCompactChosen, readNotifyPolicy } from '@cc/protocol'
import { parseJson } from '../kernel/json.js'
import { isObj } from '../kernel/json-value.js'
import { hubSelfId } from '../links/self-id.js'
import { rpcError, type RpcError } from '../kernel/rpc-error.js'

const UI_PREFS_KEY = 'ui_preferences'
const HUB_STAMP = 'hubSettingsStamp'
const OWN_ROWS = { sleepAfterMinutes: 'agents.sleepAfterMinutes', updateAgentClis: 'agents.autoApplyVersions' } as const satisfies Partial<Record<keyof UiPreferences, string>>
const OWN_ROW_FIELDS = ['sleepAfterMinutes', 'updateAgentClis'] as const satisfies readonly (keyof typeof OWN_ROWS)[]
const COMPACT_BESIDE = {
  idleShare: 'autoCompactIdleShare',
  nudge: 'autoCompactNudge',
  nudgeFirst: 'autoCompactNudgeFirst',
  nudgeSecond: 'autoCompactNudgeSecond',
} as const satisfies Record<Exclude<keyof AutoCompact, 'controlled' | 'share'>, string>
const COMPACT_BESIDE_FIELDS = ['idleShare', 'nudge', 'nudgeFirst', 'nudgeSecond'] as const satisfies readonly (keyof typeof COMPACT_BESIDE)[]

export type UiPreferenceStoreHost = { readonly emit: (e: NormalizedEvent) => void; readonly store: Store } &
  { readonly turnContinue: { settingsChanged(): void } }

export class UiPreferenceStore {
  constructor(private readonly host: UiPreferenceStoreHost) {}

  saveWorkspace(layout: Record<string, unknown>): void {
    this.host.store.settings.saveWorkspace(layout)
  }

  loadWorkspace(): Record<string, unknown> | null {
    return this.host.store.settings.loadWorkspace()
  }

  uiPreferences(): UiPreferences {
    const stored = this.storedUiPreferences()
    const prefs = parseUiPreferences({ ...stored, ...this.ownRows() })
    if (!('notifyPolicy' in stored) && !this.brokenRow()) {
      const carried = readNotifyPolicy(this.loadWorkspace()?.notifyPolicy)
      prefs.notifyPolicy = carried
      this.host.store.settings.setAppSetting(UI_PREFS_KEY, JSON.stringify({ ...stored, notifyPolicy: carried }))
    }
    prefs.sessionTools = true
    const beside: Record<string, unknown> = {}
    for (const field of COMPACT_BESIDE_FIELDS) if (COMPACT_BESIDE[field] in stored) beside[field] = stored[COMPACT_BESIDE[field]]
    if (Object.keys(beside).length > 0) prefs.autoCompact = readAutoCompact({ ...(prefs.autoCompact ?? {}), ...beside })
    return prefs
  }

  setUiPreferences(patch: UiPreferencesPatch, stamp?: HubSettingsStamp | null): { saved: UiPreferences; changed: boolean } {
    const current = this.uiPreferences()
    const { notifyPolicy: switches, autoCompact: compact, sessionTools: _alwaysOn, ...rest } = patch
    const base = current.notifyPolicy ?? readNotifyPolicy(this.loadWorkspace()?.notifyPolicy)
    const notifyPolicy = switches ? { ...base, ...switches } : undefined
    const row = this.storedUiPreferences()
    const chosen = readAutoCompactChosen({ ...(isObj(row.autoCompact) ? row.autoCompact : {}), ...Object.fromEntries(COMPACT_BESIDE_FIELDS.filter((f) => COMPACT_BESIDE[f] in row).map((f) => [f, row[COMPACT_BESIDE[f]]])) })
    const before = readAutoCompact(chosen)
    const asked: AutoCompact | undefined = compact ? { ...chosen, ...withoutUndefined(compact) } : undefined
    const storedFirst = row.autoCompactNudgeFirst
    const chosenFirst = compact?.nudgeFirst ?? (typeof storedFirst === 'number' ? storedFirst : undefined)
    if (compact && asked && asked.nudgeSecond !== null && (compact.nudgeSecond != null || compact.nudgeFirst !== undefined)) {
      const second = Math.round(asked.nudgeSecond * 100)
      if (asked.nudgeSecond > asked.share - NUDGE_MARGIN + 1e-9) {
        throw refusal(`The second reminder (${second}%) must be at least ${Math.round(NUDGE_MARGIN * 100)} points below the share agents compact at (${Math.round(asked.share * 100)}%): the tool's own compaction would come first.`)
      }
      if (compact.nudgeSecond != null && asked.nudgeSecond < MIN_NUDGE_SECOND - 1e-9) {
        throw refusal(`The second reminder (${second}%) must be at least ${Math.round(MIN_NUDGE_SECOND * 100)}%: the first one sits ${Math.round(NUDGE_MARGIN * 100)} points under it, and not under ${Math.round(MIN_NUDGE_SHARE * 100)}%.`)
      }
      if (chosenFirst !== undefined && asked.nudgeSecond <= chosenFirst + 1e-9) {
        throw refusal(`The second reminder (${second}%) must be above the first (${Math.round(chosenFirst * 100)}%).`)
      }
    }
    const merged = asked ? readAutoCompact(asked) : undefined
    const compactKeys = Object.keys(withoutUndefined(compact ?? {}))
    const autoCompact = merged && compactKeys.some((k) => !(k in COMPACT_BESIDE)) ? { controlled: merged.controlled, share: merged.share } : undefined
    const besides: Record<string, unknown> = {}
    if (compact && merged) for (const field of COMPACT_BESIDE_FIELDS) if (compact[field] !== undefined || (field !== 'nudgeFirst' && merged[field] !== before[field])) besides[COMPACT_BESIDE[field]] = merged[field]
    const written = {
      ...rest,
      ...(notifyPolicy ? { notifyPolicy } : {}),
      ...(autoCompact ? { autoCompact } : {}),
      ...besides,
    }
    const stored = this.storedUiPreferences()
    const { sleepAfterMinutes: _sleep, updateAgentClis: _clis, ...inRow } = written
    const ownRows = OWN_ROW_FIELDS.filter((f) => patch[f] !== undefined && patch[f] !== current[f])
    const { autoCompact: _two, ...shown } = written
    for (const key of Object.values(COMPACT_BESIDE)) delete (shown as Record<string, unknown>)[key]
    const saved = { ...current, ...shown, ...(merged ? { autoCompact: merged } : {}) }
    const record = JSON.stringify({ ...stored, ...inRow, ...(stamp !== undefined ? { [HUB_STAMP]: stamp } : {}) })
    if (ownRows.length === 0 && record === this.host.store.settings.appSetting(UI_PREFS_KEY)) return { saved, changed: false }
    this.host.store.settings.setAppSetting(UI_PREFS_KEY, record)
    for (const f of ownRows) this.host.store.settings.setAppSetting(OWN_ROWS[f], String(patch[f] ?? 'off'))
    this.host.emit({ type: 'prefs_changed' })
    if ('continueAfterLimit' in written || 'continueOnNetwork' in written) this.host.turnContinue.settingsChanged()
    return { saved, changed: true }
  }

  looksCarried(): boolean {
    return this.brokenRow() || 'pages' in this.storedUiPreferences()
  }

  hubStamp(): HubSettingsStamp | null {
    const held = HubSettingsStamp.safeParse(this.storedUiPreferences()[HUB_STAMP])
    return held.success ? held.data : null
  }

  hostId(): string {
    return hubSelfId(this.host.store)
  }

  private ownRows(): Record<string, unknown> {
    return Object.fromEntries(
      OWN_ROW_FIELDS.map((f) => {
        const raw = this.host.store.settings.appSetting(OWN_ROWS[f])
        return [f, raw === 'off' ? null : (parseJson(raw) ?? undefined)]
      }),
    )
  }

  private storedUiPreferences(): Record<string, unknown> {
    const raw = this.host.store.settings.appSetting(UI_PREFS_KEY)
    if (raw === null) return {}
    const v = parseJson(raw)
    if (isObj(v)) return v
    if (!this.brokenPrefsSaid) {
      this.brokenPrefsSaid = true
      console.error(`[agent-host] app_settings.${UI_PREFS_KEY} is not a JSON object; screen preferences read as their defaults until the next change`)
    }
    return {}
  }

  private brokenPrefsSaid = false

  private brokenRow(): boolean {
    const raw = this.host.store.settings.appSetting(UI_PREFS_KEY)
    return raw !== null && !isObj(parseJson(raw))
  }
}

function refusal(message: string): RpcError {
  return rpcError(message, 'refused', { retryable: false, data: { reason: 'bad_value' } })
}

function withoutUndefined(o: Partial<AutoCompact>): Partial<AutoCompact> {
  return {
    ...(o.controlled !== undefined ? { controlled: o.controlled } : {}),
    ...(o.share !== undefined ? { share: o.share } : {}),
    ...(o.idleShare !== undefined ? { idleShare: o.idleShare } : {}),
    ...(o.nudge !== undefined ? { nudge: o.nudge } : {}),
    ...(o.nudgeFirst !== undefined ? { nudgeFirst: o.nudgeFirst } : {}),
    ...(o.nudgeSecond !== undefined ? { nudgeSecond: o.nudgeSecond } : {}),
  }
}
