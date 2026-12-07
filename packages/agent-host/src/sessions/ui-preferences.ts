import type { AutoCompact, UiPreferences, UiPreferencesPatch } from '@cc/protocol'
import { HubSettingsStamp, MIN_NUDGE_SECOND, MIN_NUDGE_SHARE, NUDGE_MARGIN, parseUiPreferences, readAutoCompact, readAutoCompactChosen, readNotifyPolicy } from '@cc/protocol'
import { parseJson } from '../dev-services/store/json.js'
import { isObj } from '../kernel/json-value.js'
import { hubSelfId } from '../links/self-id.js'
import { rpcError, type RpcError } from '../kernel/rpc-error.js'
import type { DelegationHost } from './delegation-host.js'
import type { SessionTrashHost } from './session-trash.js'
import type { TurnContinue } from './turn-continue.js'

/**
 * The single app_setting key where the whole set of screen preferences lives.
 *
 * If each preference got its own key, reading them would grow the same way, and above all
 * "fetch all screen preferences on startup" would only be possible for whoever knows the list of
 * keys. As one blob, that list belongs to the schema (UiPreferences).
 */
const UI_PREFS_KEY = 'ui_preferences'
/** The record's field holding the stamp of the hub settings in force here (`HubSettingsStamp`, links/hub-settings.ts) */
const HUB_STAMP = 'hubSettingsStamp'
/**
 * The fields of the auto-compact setting an older build does not know (#1451, #1492), each stored beside the record so an
 * older build's save of `autoCompact` cannot erase it. `controlled` and `share` stay inside it, where every build reads them.
 */
const COMPACT_BESIDE = {
  idleShare: 'autoCompactIdleShare',
  nudge: 'autoCompactNudge',
  nudgeFirst: 'autoCompactNudgeFirst',
  nudgeSecond: 'autoCompactNudgeSecond',
} as const satisfies Record<Exclude<keyof AutoCompact, 'controlled' | 'share'>, string>
const COMPACT_BESIDE_FIELDS = ['idleShare', 'nudge', 'nudgeFirst', 'nudgeSecond'] as const satisfies readonly (keyof typeof COMPACT_BESIDE)[]

/**
 * What the screen preferences reach of the session manager (#428), typed as the manager declares each member. The
 * manager builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type UiPreferenceStoreHost = Pick<DelegationHost, 'emit' | 'meta' | 'store'> &
  Pick<SessionTrashHost, 'appsHub'> & { readonly turnContinue: Pick<TurnContinue, 'settingsChanged'> }

/**
 * The screen's preferences (UiPreferences) and its workspace layout, kept in the store for every window: read as one
 * record, written back with only what changed. The session tools switch it once applied to every live session (#382)
 * is always on now (2026-10-20).
 * Moved out of the session manager as it was (#428); what it reaches of the manager is `UiPreferenceStoreHost`.
 */
export class UiPreferenceStore {
  constructor(private readonly host: UiPreferenceStoreHost) {}

  saveWorkspace(layout: Record<string, unknown>): void {
    this.host.store.settings.saveWorkspace(layout)
  }

  loadWorkspace(): Record<string, unknown> | null {
    return this.host.store.settings.loadWorkspace()
  }

  /**
   * Screen preferences (UiPreferences) — read as one blob, and written back accepting **only what
   * changed.**
   *
   * Corrupted JSON is treated the same as if it did not exist (parseUiPreferences), and said once on
   * stderr with the row it came from. The app failing to start because of a single broken setting is
   * worse than losing one value the person had chosen.
   */
  uiPreferences(): UiPreferences {
    const stored = this.storedUiPreferences()
    const prefs = parseUiPreferences(stored)
    /*
     * The notification switches moved here from the workspace snapshot (#1306): the first read that finds no `notifyPolicy` in the record takes the snapshot's (the defaults, when the
     * window never saved one) and writes it, and from then on the record has the field, so a snapshot an older window still
     * writes never overrides a switch chosen since. The window keeps writing the snapshot too (an older build reads it); this
     * record is the one read here.
     */
    if (!('notifyPolicy' in stored) && !this.brokenRow()) {
      const carried = readNotifyPolicy(this.loadWorkspace()?.notifyPolicy)
      prefs.notifyPolicy = carried
      this.host.store.settings.setAppSetting(UI_PREFS_KEY, JSON.stringify({ ...stored, notifyPolicy: carried }))
    }
    /*
     * "Allow auto from a linked computer" fails closed (#1273, owner decision 2026-10-19): its only job is to
     * restrict, and a damaged record must not bring back what the person turned off. Absent still reads as on (the
     * default); a row that is not an object, or a value that is not true or false, reads as off.
     */
    if (this.brokenRow() || ('hubAuto' in stored && typeof stored.hubAuto !== 'boolean')) prefs.hubAuto = false
    /*
     * "Let sessions look at other sessions" is always on (owner decision 2026-10-20): the field stays in the record for older
     * builds, and a false one stored before, or sent by an older window, is not read
     */
    prefs.sessionTools = true
    /*
     * The resting-session share (#1451) and the notices' settings (#1492) are stored beside the auto-compact record, not in
     * it. An older build writes `autoCompact` back as the two fields it knows, so a third inside it was erased by any save
     * there (measured on the previous build); a top-level field of the record is kept by every build (`{ ...stored, ...written }`).
     */
    const beside: Record<string, unknown> = {}
    for (const field of COMPACT_BESIDE_FIELDS) if (COMPACT_BESIDE[field] in stored) beside[field] = stored[COMPACT_BESIDE[field]]
    if (Object.keys(beside).length > 0) prefs.autoCompact = readAutoCompact({ ...(prefs.autoCompact ?? {}), ...beside })
    return prefs
  }

  /**
   * Writes the patch **over the stored record, not over this build's reading of it** (#384). Another
   * build reads and writes the same row: during a host swap, and after a person goes back a release.
   * A field this build does not know, or a value it cannot read (a theme mode a newer build added),
   * stays as it was unless the patch sets it, so changing the text size in an older build does not
   * reset what a newer one chose.
   * `changed` is false, and nothing is written or told, when the record stays as it is (#2621: two hosts linking each other).
   * `stamp`: the hub settings' stamp kept with it, null to drop it; absent leaves it as it is
   */
  setUiPreferences(patch: UiPreferencesPatch, stamp?: HubSettingsStamp | null): { saved: UiPreferences; changed: boolean } {
    const current = this.uiPreferences()
    // The switches are merged one by one (#1306): a patch carries only those that change, and two writers (the window, the
    // assistant) changing different ones do not undo each other. `current` has the field once the read above carried it; a
    // row that is not a JSON object has none, and the switches then start from the snapshot's, as the window shows them
    // The session tools switch is always on (2026-10-20): what an older window sends for it is not stored
    const { notifyPolicy: switches, autoCompact: compact, sessionTools: _alwaysOn, ...rest } = patch
    const base = current.notifyPolicy ?? readNotifyPolicy(this.loadWorkspace()?.notifyPolicy)
    const notifyPolicy = switches ? { ...base, ...switches } : undefined
    // The auto-compact setting is merged one field at a time too (#1376), over what is stored, field by field read
    // over what was chosen, not over what is in force: a first share held under the second comes back when the second moves up
    const row = this.storedUiPreferences()
    const chosen = readAutoCompactChosen({ ...(isObj(row.autoCompact) ? row.autoCompact : {}), ...Object.fromEntries(COMPACT_BESIDE_FIELDS.filter((f) => COMPACT_BESIDE[f] in row).map((f) => [f, row[COMPACT_BESIDE[f]]])) })
    const before = readAutoCompact(chosen)
    const asked: AutoCompact | undefined = compact ? { ...chosen, ...withoutUndefined(compact) } : undefined
    // The whole setting that would result is judged, not the patch (#1504): the two notice shares sit in order, below the
    // tool's own compaction share, and a patch that moves both is judged on the new share. A person's choice that does not fit
    // is refused; a share moved under a second share chosen before is not a choice, and takes it down, and a first share the person
    // never chose is not judged: it is held under the second (`settledAutoCompact`).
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
    // The record keeps the two fields every build knows; the others go beside it (`COMPACT_BESIDE`)
    const compactKeys = Object.keys(withoutUndefined(compact ?? {}))
    const autoCompact = merged && compactKeys.some((k) => !(k in COMPACT_BESIDE)) ? { controlled: merged.controlled, share: merged.share } : undefined
    const besides: Record<string, unknown> = {}
    // A field the patch sets, and the second share when it was held to a share that moved
    if (compact && merged) for (const field of COMPACT_BESIDE_FIELDS) if (compact[field] !== undefined || (field !== 'nudgeFirst' && merged[field] !== before[field])) besides[COMPACT_BESIDE[field]] = merged[field]
    const written = {
      ...rest,
      ...(notifyPolicy ? { notifyPolicy } : {}),
      ...(autoCompact ? { autoCompact } : {}),
      ...besides,
    }
    const stored = this.storedUiPreferences()
    /*
     * A damaged "Allow auto from a linked computer" reads as off (`uiPreferences`), and stays off once rewritten (#1273): a
     * broken row reads back as `{}`, so saving any other setting over it would drop the field, and absent reads as on. Written
     * as off, unless this change sets it
     */
    const damaged = this.brokenRow() || ('hubAuto' in stored && typeof stored.hubAuto !== 'boolean')
    const kept = damaged && patch.hubAuto === undefined ? { hubAuto: false } : {}
    const { autoCompact: _two, ...shown } = written
    for (const key of Object.values(COMPACT_BESIDE)) delete (shown as Record<string, unknown>)[key]
    const saved = { ...current, ...shown, ...(merged ? { autoCompact: merged } : {}) }
    const record = JSON.stringify({ ...stored, ...kept, ...written, ...(stamp !== undefined ? { [HUB_STAMP]: stamp } : {}) })
    if (record === this.host.store.settings.appSetting(UI_PREFS_KEY)) return { saved, changed: false }
    this.host.store.settings.setAppSetting(UI_PREFS_KEY, record)
    // Every window hears it (`prefs_changed`): one that did not make the change reads the record again
    this.host.emit({ type: 'prefs_changed' })
    // A continue setting turned off ends the waits it stood for now, not when each comes due (#1415)
    if ('continueAfterLimit' in written || 'continueOnNetwork' in written) this.host.turnContinue.settingsChanged()
    return { saved, changed: true }
  }

  /** The stamp of the hub settings in force here, if one is held (links/hub-settings.ts) */
  hubStamp(): HubSettingsStamp | null {
    const held = HubSettingsStamp.safeParse(this.storedUiPreferences()[HUB_STAMP])
    return held.success ? held.data : null
  }

  /** This host's id, the one its stamps carry */
  hostId(): string {
    return hubSelfId(this.host.store)
  }

  /** The stored record as written, every field kept; `{}` for none or for one that is not a JSON object */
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

  /** Whether the row is there but is not a JSON object */
  private brokenRow(): boolean {
    const raw = this.host.store.settings.appSetting(UI_PREFS_KEY)
    return raw !== null && !isObj(parseJson(raw))
  }
}

/** The host understood the change and said no: the `refused` code, not a fault of the host (`internal`) */
function refusal(message: string): RpcError {
  return rpcError(message, 'refused', { retryable: false, data: { reason: 'bad_value' } })
}

/** A patch's fields that are set: `undefined` is no change, `null` is (the second notice's share back to the default) */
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
