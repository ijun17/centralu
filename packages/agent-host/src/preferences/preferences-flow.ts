import { HIDDEN_CHARS, ASSISTANT_CHANGE, notifyPolicyOf, errorMessage, SessionId, ThemeFileContent, freeThemeId, isPresetThemeId, pickableThemes, formatThemeFile, ThemeId, type ThemeFileEntry, type LineHeight, autoCompactOf, listedModel, type AutoCompact, type ModelOption, UiPreferencesPatch, nearestTextSize, type UiPreferences, type UpdateStatus } from '@cc/protocol'
import type { AskChange, LevelsAllowed } from '../sessions/port.js'
import { issuesOf, type WindowCalls, type WindowPort, withWindow } from '../sessions/window-rpc.js'

export type PreferencesAnswer = { ok: true; text: string } | { ok: false; error: string }

/** What `set_preferences` changes (#1219, preferences and the session archive): each field is one setting the window offers; absent means leave it */
export type PreferenceChanges = {
  /** A theme by id or name; it sets the dark or the light side by the theme's base, and shows that side */
  theme?: string
  textSize?: number
  bodyFont?: string
  codeFont?: string
  lineHeight?: LineHeight
  /** Minutes of quiet before an idle session sleeps, or 'never' */
  idleSleepMinutes?: number | 'never'
  /** "Automatic updates" (2026-10-20): checking, and installing and applying when idle, as one setting */
  autoUpdate?: boolean
  moveIdleSessionsToNewAgentCli?: boolean
  /** "Send with Ctrl+Enter instead of Enter" (#1219, fourth slice): a way of typing, kept on the host with the other screen preferences */
  sendWithModifierEnter?: boolean
  /** "Continue after a usage limit resets" and "Continue when the network is back" (#1415): this computer continues such stops by itself */
  continueAfterLimit?: boolean
  continueOnNetwork?: boolean
  /** The sidebar groups to fold or unfold (#666), by the session whose children they hide: a way of looking, nothing more */
  foldedGroups?: { fold?: string[]; unfold?: string[] }
  /**
   * The notification switches (#1306), the ones to change. The "error" and "every session finished" ones are gone from the
   * product (2026-10-20): no field, though the stored record keeps them for older builds
   */
  notifications?: { approval?: boolean; done?: boolean; whenFocused?: boolean; sound?: boolean }
  /** When agents compact by themselves (#1376): whether Centralu sets it, and the share of the model's window; the ones to change */
  autoCompact?: { controlled?: boolean; share?: number; idleShare?: number; nudge?: boolean; nudgeFirst?: number; nudgeSecond?: number | null }
  /** The model and effort start_agent runs per tool and difficulty (#729); null clears one. The ones to change, merged into the saved map */
  agentModels?: Record<string, Partial<Record<'light' | 'standard' | 'heavy', { model: string; effort?: string } | null>>>
  /** Writes a theme file as Settings does (`themes.save`): no id makes a new file named after the theme, an id replaces that file. It does not pick the theme; `theme` does */
  themeFile?: { id?: string; name: string; base: 'dark' | 'light'; tokens: Record<string, string> }
  /** Removes a theme file by id (it is kept in the folder's `.removed/`); a side that showed it goes back to its preset */
  deleteThemeFile?: string
}

/** A theme the person can pick: a preset, or a theme file that reads cleanly */
export type ThemeChoice = { id: string; name: string; base: 'dark' | 'light'; file: boolean }

/** Every setting Settings shows, as `get_preferences` reads them; a part the host could not read is null */
export type PreferenceFacts = {
  prefs: UiPreferences
  /** How many levels the person lets a project have (`LevelsAllowed`) */
  levels: number
  choices: ThemeChoice[]
  files: readonly ThemeFileEntry[] | null
  themeFile?: string
  sleep: { afterMinutes: number | null } | null
  updates: UpdateStatus | null
  versions: { autoApply: boolean } | null
}

/** A part of a `set_preferences` call, as a line that says it was not changed names it */
export type PreferencePart = 'appearance' | 'notifications' | 'autoCompact' | 'idleSleep' | 'autoUpdates' | 'agentVersions' | 'themeFile'

/** What a denied card keeps as it was */
export type PreferenceStays = 'approvalAndSound' | 'approval' | 'sound' | 'update'

/**
 * The words of the preference commands' answers, which the MCP module writes (design §10: `PREFERENCES_ALL_TEXTS`,
 * tools/centralu/texts.ts); the flow passes the facts. The person's cards are worded here
 */
export type PreferencesTexts = {
  noWindow: string
  unread(reason: string): string
  settings(f: PreferenceFacts): string
  themeFileId(id: string): string
  themeFileIssues(issues: string): string
  themeFileHidden: string
  themeFileTooLarge: string
  presetId(id: string): string
  textSize: string
  fontHidden(key: 'bodyFont' | 'codeFont'): string
  issues(issues: string): string
  idleSleep: string
  notAgentCli(tool: string, known: readonly string[]): string
  emptyModel: string
  modelHidden: string
  notSessionId(id: string): string
  themeEmpty: string
  themeHidden: string
  severalThemes(wanted: string, ids: readonly string[]): string
  noTheme(wanted: string, choices: readonly ThemeChoice[]): string
  themeFileWritten(f: ThemeFileEntry): string
  appearance(now: UiPreferences, set: readonly string[], theme: ThemeChoice | null): string
  modelNotListed(tool: string, model: string): string
  effortNotListed(effort: string, model: string, efforts: readonly string[]): string
  notifications(now: ReturnType<typeof notifyPolicyOf>): string
  autoCompact(now: AutoCompact): string
  idleSleepNow(afterMinutes: number | null): string
  autoUpdatesOn: string
  autoUpdates(now: Pick<UpdateStatus, 'auto' | 'autoApply'>): string
  autoUpdatesHalf(now: Pick<UpdateStatus, 'auto' | 'autoApply'>): string
  agentVersions(on: boolean): string
  notThemeFileId(id: string): string
  noThemeFile(id: string): string
  themeFileRemoved(id: string, keptAt: string, back: boolean): string
  themeNotPicked(why: string): string
  failed(part: PreferencePart, why: string): string
  answer(done: readonly string[], failed: readonly string[]): string
  denied(stays: PreferenceStays): string
  withdrawn: string
  nothingRestarted: string
  restarted(restarted: readonly string[], busy: readonly string[]): string
}

/** The window's calls the preference commands make, and no others */
export type PreferencesMethod =
  | 'prefs.get'
  | 'prefs.set'
  | 'themes.list'
  | 'themes.save'
  | 'themes.remove'
  | 'agents.sleepPolicy'
  | 'agents.setSleepPolicy'
  | 'updates.status'
  | 'updates.setAuto'
  | 'updates.setAutoApply'
  | 'agents.versions'
  | 'agents.setAutoApplyVersions'
  | 'agents.applyVersions'
  | 'agents.detect'
  | 'agents.models'
type Calls = WindowCalls<PreferencesMethod>

/** What the preference commands reach of the sessions: the window, its cards, and the words of their answers */
export type PreferencesFlowHost = { readonly window: WindowPort<PreferencesMethod>; readonly askChange: AskChange; readonly levelsAllowed: LevelsAllowed; readonly preferencesTexts: PreferencesTexts }


/** The card for turning automatic updates on (see the comment where it is asked) */
const UPDATE_CARD =
  'Turn on "Automatic updates"? From then on this computer checks for a newer Centralu, installs it by itself as soon as one is published, ' +
  'and the desktop window relaunches into it when nothing is busy, without asking again. You can turn it off in Settings, Updates.'

/** The reader refuses a theme file bigger than this (themes.ts) */
const THEME_FILE_MAX_BYTES = 256 * 1024

/** The most groups `UiPreferences.foldedGroups` holds (the window drops the oldest fold past it) */
const FOLDED_GROUPS_MAX = 500

/**
 * The Assistant's preference commands (#1219): `get_preferences` reads every setting Settings shows, `set_preferences` changes
 * the reversible ones the window offers. Each is the window's own call through the router: the method's own schema, the same
 * handler. What the window keeps for itself, or that widens what agents may do (agent ceiling, depth, trust, approval rules)
 * has no field here: the trust commands (`trust-flow.ts`) change those, each behind its own card where it widens. "Let sessions
 * look at other sessions" is always on (owner decision 2026-10-20), so neither command names it. Reversible means no card, with
 * two exceptions. Turning off the notification for an approval (the one that says a card waits) asks first, and so does the
 * sound while it still notifies. Neither command names the dropped "error" and "every session finished" notifications; their
 * stored switches stay for older builds. And "Automatic updates" turned **on** asks first, in every preset. With it on, this
 * computer installs a newer Centralu by itself, so code arrives without a later question; `update_centralu` never touches that
 * switch for the same reason (docs/agent-host/lifecycle/updates.md). Turning it off, and every other switch, acts at once.
 */
export class PreferencesFlow {
  constructor(private readonly host: PreferencesFlowHost) {}

  private get texts(): PreferencesTexts {
    return this.host.preferencesTexts
  }

  /** A command against the window: refused without one, a thrown error answered with its message */
  private windowed(run: (call: Calls) => Promise<PreferencesAnswer>): Promise<PreferencesAnswer> {
    return withWindow(this.host.window(), this.texts.noWindow, run)
  }

  /** Every setting Settings shows, one line each; a part the host cannot read says so, and the rest still answers */
  get(themeFile?: string): Promise<PreferencesAnswer> {
    return this.windowed(async (call) => {
      const [prefs, themes, sleep, updates, versions] = await Promise.allSettled([
        call('prefs.get', {}),
        call('themes.list', {}),
        call('agents.sleepPolicy', {}),
        call('updates.status', { force: false }),
        call('agents.versions', { force: false }),
      ])
      if (prefs.status === 'rejected') return { ok: false, error: this.texts.unread(prefs.reason instanceof Error ? prefs.reason.message : String(prefs.reason)) }
      const value = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null)
      const files = value(themes)
      const text = this.texts.settings({
        prefs: prefs.value, levels: this.host.levelsAllowed(prefs.value), choices: pickableThemes(files ?? []), files, ...(themeFile ? { themeFile } : {}), sleep: value(sleep), updates: value(updates), versions: value(versions),
      })
      return { ok: true, text }
    })
  }

  set(sessionId: string, changes: PreferenceChanges, signal?: AbortSignal): Promise<PreferencesAnswer> {
    return this.windowed(async (call) => {
      // Everything that can be known first is refused before anything changes
      const patch: Record<string, unknown> = {}
      let theme: ThemeChoice | null = null
      const done: string[] = []
      const failed: string[] = []
      const modelWarnings: string[] = []
      /*
       * Every check comes first and the theme file is written last, so a refused call leaves nothing behind. A theme named in
       * the same call as the file that makes it cannot be looked up yet: it is looked up after the write (a miss then is a
       * partial success, said so).
       */
      const file = changes.themeFile
      if (file !== undefined) {
        const bad = this.themeFileRefusal(file)
        if (bad) return { ok: false, error: bad }
        // A preset's id is not taken by a new file (#2214); a file stored under it already is edited in place
        const named = file.id?.trim()
        if (named && isPresetThemeId(named) && !(await call('themes.list', {})).some((f) => f.id === named)) return { ok: false, error: this.texts.presetId(named) }
      }
      if (changes.theme !== undefined) {
        const found = await this.theme(call, changes.theme)
        const wanted = changes.theme.trim().toLowerCase()
        const madeHere = file !== undefined && (file.name.trim().toLowerCase() === wanted || (await this.idOfFile(call, file)) === wanted)
        if (typeof found === 'string' && !madeHere) return { ok: false, error: found }
      }
      if (changes.textSize !== undefined) {
        if (!Number.isFinite(changes.textSize)) return { ok: false, error: this.texts.textSize }
        patch.textSize = nearestTextSize(changes.textSize)
      }
      for (const key of ['bodyFont', 'codeFont'] as const) {
        const value = changes[key]
        if (value === undefined) continue
        if (HIDDEN_CHARS.test(value)) return { ok: false, error: this.texts.fontHidden(key) }
        patch[key] = value.trim()
      }
      if (changes.agentModels !== undefined) {
        const merged = await this.mergedAgentModels(call, changes.agentModels)
        if (typeof merged === 'string') return { ok: false, error: merged }
        patch.agentModels = merged.models
        modelWarnings.push(...merged.warnings)
      }
      if (changes.lineHeight !== undefined) patch.lineHeight = changes.lineHeight
      if (changes.sendWithModifierEnter !== undefined) patch.sendWithModifierEnter = changes.sendWithModifierEnter
      if (changes.continueAfterLimit !== undefined) patch.continueAfterLimit = changes.continueAfterLimit
      if (changes.continueOnNetwork !== undefined) patch.continueOnNetwork = changes.continueOnNetwork
      if (changes.foldedGroups !== undefined) {
        const keys = await this.foldedKeys(call, changes.foldedGroups)
        if (typeof keys === 'string') return { ok: false, error: keys }
        patch.foldedGroups = keys
      }
      const parsed = UiPreferencesPatch.safeParse(patch)
      if (!parsed.success) return { ok: false, error: this.texts.issues(issuesOf(parsed.error)) }
      const sleep = changes.idleSleepMinutes
      if (sleep !== undefined && sleep !== 'never' && !(Number.isInteger(sleep) && sleep > 0)) {
        return { ok: false, error: this.texts.idleSleep }
      }

      let written: ThemeFileEntry | null = null
      if (file !== undefined) {
        try {
          const saved = await call('themes.save', { id: file.id?.trim() || null, content: { name: file.name.trim(), base: file.base, tokens: file.tokens } })
          written = saved
          done.push(this.texts.themeFileWritten(saved))
        } catch (e) {
          return { ok: false, error: errorMessage(e) }
        }
      }
      let toApply = parsed.data
      if (changes.theme !== undefined) {
        // The name of the file made in this call is that file's, also when a preset has the same name (#2214): its id, not the name, is looked up
        const found = await this.theme(call, written && changes.theme.trim().toLowerCase() === written.name.toLowerCase() ? written.id : changes.theme)
        if (typeof found === 'string') failed.push(this.texts.themeNotPicked(found))
        else {
          theme = found
          patch.themeMode = found.base
          patch[found.base === 'dark' ? 'themeDark' : 'themeLight'] = found.id
          // The ids come from the themes the window lists and the base is dark or light, so the patch still holds
          toApply = UiPreferencesPatch.parse(patch)
        }
      }

      const attempt = async (part: PreferencePart, run: () => Promise<string>) => {
        try {
          done.push(await run())
        } catch (e) {
          failed.push(this.texts.failed(part, errorMessage(e)))
        }
      }

      if (Object.keys(patch).length) {
        await attempt('appearance', async () => {
          const now = await call('prefs.set', { patch: toApply })
          return [this.texts.appearance(now, Object.keys(patch), theme), ...modelWarnings].join(' ')
        })
      }
      // The notification switches (#1306): only those named change, merged into the host's record one by one
      const switches: Record<string, boolean> = Object.fromEntries(Object.entries(changes.notifications ?? {}).filter(([, v]) => v !== undefined))
      /*
       * Turning off what tells the person a card waits asks first: the Assistant would be choosing what the person stops
       * hearing about. That is the notification for an approval, and the sound, which is how it reaches someone who is away
       * (notices.ts alerts through the sound; the OS banner path does not reach them), so turning the sound off counts while an
       * approval would still notify. Turning them on, and every other switch, asks nothing. A denial keeps them as they were,
       * and the other switches of the call still change. A switch already off is no change.
       */
      if (switches.approval === false || switches.sound === false) {
        let current: Partial<Record<'approval' | 'sound', boolean>> = {}
        try {
          current = notifyPolicyOf(await call('prefs.get', {}))
        } catch {
          /* unread: treated as on, so it asks */
        }
        // One already off needs no write, and none is made: nothing the card did not name goes out after it
        const turning = switches.approval === false && current.approval !== false
        if (switches.approval === false && !turning) delete switches.approval
        const muting = switches.sound === false && current.sound !== false
        if (switches.sound === false && !muting) delete switches.sound
        // The sound counts while an approval notifies now: off with it in one call, the card names both
        const silences = muting && current.approval !== false
        if (turning || silences) {
          const stop = turning
            ? 'Stop the "awaiting approval" notification? Centralu would no longer show a notice or play a sound when an agent waits for your approval, ' +
              'so an approval could go unnoticed while you are away. You can turn it back on in Settings, Notifications.'
            : ''
          const sound = silences
            ? turning
              ? ' The sound is also turned off, and the sound is how an approval reaches you when you are away.'
              : 'Turn off the notification sound? The sound is how an approval reaches you when you are away; without it an approval shows a notice only, which you may not see. You can turn it back on in Settings, Notifications.'
            : ''
          const refused = await this.ask(sessionId, stop + sound, signal, turning && silences ? 'approvalAndSound' : turning ? 'approval' : 'sound')
          if (refused) {
            failed.push(this.texts.failed('notifications', refused))
            delete switches.approval
            // With an approval still notifying, the sound stays on too: off, it would silence it
            if (silences) delete switches.sound
          }
        }
        // An approval no longer notifies: the sound goes off with nothing to silence, and nothing asks
      }
      if (Object.keys(switches).length) {
        await attempt('notifications', async () => {
          return this.texts.notifications(notifyPolicyOf(await call('prefs.set', { patch: { notifyPolicy: switches } })))
        })
      }
      // When agents compact (#1376): reversible and only theirs to read, so no card; applies to a session's next process start
      const compact = Object.fromEntries(Object.entries(changes.autoCompact ?? {}).filter(([, v]) => v !== undefined))
      if (Object.keys(compact).length) {
        await attempt('autoCompact', async () => {
          const checked = UiPreferencesPatch.safeParse({ autoCompact: compact })
          if (!checked.success) throw new Error(this.texts.issues(issuesOf(checked.error)))
          return this.texts.autoCompact(autoCompactOf(await call('prefs.set', { patch: checked.data })))
        })
      }
      if (sleep !== undefined) {
        await attempt('idleSleep', async () => {
          const now = await call('agents.setSleepPolicy', { afterMinutes: sleep === 'never' ? null : sleep })
          return this.texts.idleSleepNow(now.afterMinutes)
        })
      }
      /*
       * "Automatic updates" (owner decision 2026-10-20): one setting over the two stored switches, checking (`updates.setAuto`)
       * and installing and applying when idle (`updates.setAutoApply`). Code arrives unasked once both are on, so turning it on
       * asks unless both are on already (unread counts as off, so it asks). Turning it off asks nothing, and turns installing
       * off first, so a check landing between the two calls installs nothing. Both setters are called either way (each does
       * nothing when already so): a card may stand for minutes, and what was read before it may have changed. Checking goes on
       * first, so its check finds the release before installing is on to take it. (docs/agent-host/lifecycle/updates.md)
       */
      if (changes.autoUpdate !== undefined) {
        const on = changes.autoUpdate
        let go = true
        if (on) {
          let both = false
          try {
            const before = await call('updates.status', { force: false })
            both = before.auto && before.autoApply
          } catch {
            /* unread: asked as if off */
          }
          if (both) {
            done.push(this.texts.autoUpdatesOn)
            go = false
          } else {
            const refused = await this.ask(sessionId, UPDATE_CARD, signal, 'update')
            if (refused) {
              failed.push(this.texts.failed('autoUpdates', refused))
              go = false
            }
          }
        }
        if (go) {
          const steps: ['updates.setAuto' | 'updates.setAutoApply', boolean][] = on
            ? [['updates.setAuto', true], ['updates.setAutoApply', true]]
            : [['updates.setAutoApply', false], ['updates.setAuto', false]]
          try {
            let now: UpdateStatus | null = null
            for (const [method, enabled] of steps) now = await call(method, { enabled })
            if (now) done.push(this.texts.autoUpdates(now))
          } catch (e) {
            // Halfway is a change too: say which half is on now, when that can be read
            const now = await call('updates.status', { force: false }).catch(() => null)
            if (now) done.push(this.texts.autoUpdatesHalf(now))
            failed.push(this.texts.failed('autoUpdates', errorMessage(e)))
          }
        }
      }
      if (changes.moveIdleSessionsToNewAgentCli !== undefined) {
        const enabled = changes.moveIdleSessionsToNewAgentCli
        await attempt('agentVersions', async () => {
          const now = await call('agents.setAutoApplyVersions', { enabled })
          return this.texts.agentVersions(now.autoApply)
        })
      }

      if (changes.deleteThemeFile !== undefined) {
        const id = changes.deleteThemeFile.trim()
        await attempt('themeFile', async () => {
          if (!ThemeId.safeParse(id).success) throw new Error(this.texts.notThemeFileId(id))
          const { removed, keptAt } = await call('themes.remove', { id })
          if (!removed) throw new Error(this.texts.noThemeFile(id))
          // A side that showed it goes back to its preset, as Settings does
          const now = await call('prefs.get', {})
          const back: Record<string, string> = {}
          if (now.themeDark === id) back.themeDark = 'dark'
          if (now.themeLight === id) back.themeLight = 'light'
          if (Object.keys(back).length) await call('prefs.set', { patch: back })
          return this.texts.themeFileRemoved(id, keptAt ?? '', Object.keys(back).length > 0)
        })
      }

      if (!done.length) return { ok: false, error: failed.join(' ') }
      return { ok: true, text: this.texts.answer(done, failed) }
    })
  }

  /**
   * The folded groups after this change: the window's list as it is now, less the unfolded sessions' groups, with the
   * folded ones last (the oldest fold is dropped past the cap, as the window drops it). The patch carries the whole list, since
   * a list cannot be patched by one entry. Or the sentence that says what is wrong with an id
   */
  private async foldedKeys(call: Calls, change: { fold?: string[]; unfold?: string[] }): Promise<string[] | string> {
    const keyOf = (id: string): string | null => {
      const ok = SessionId.safeParse(id.trim())
      return ok.success ? `session:${ok.data}` : null
    }
    const fold = (change.fold ?? []).map((id) => [id, keyOf(id)] as const)
    const unfold = (change.unfold ?? []).map((id) => [id, keyOf(id)] as const)
    const bad = [...fold, ...unfold].find(([, key]) => key === null)
    if (bad) return this.texts.notSessionId(bad[0])
    const drop = new Set(unfold.map(([, key]) => key))
    const add = fold.flatMap(([, key]) => (key === null ? [] : [key]))
    const now = (await call('prefs.get', {})).foldedGroups
    const kept = now.filter((key) => !drop.has(key) && !add.includes(key))
    return [...kept, ...add].slice(-FOLDED_GROUPS_MAX)
  }

  /**
   * The saved models with this call's changes merged in (the patch carries the whole map), or the sentence that says what is
   * wrong. The map steers every start with a difficulty in every project, so the tool must be an agent CLI on this
   * computer. A model or effort is free text, as Settings' picker takes with "Other…", also when the tool lists its models
   * (a newer id may not be in the list yet); one the list lacks is saved as typed and said so in a warning. Clearing a
   * difficulty that was never set changes nothing and leaves no empty entry.
   */
  private async mergedAgentModels(call: Calls, change: NonNullable<PreferenceChanges['agentModels']>): Promise<{ models: Record<string, Record<string, unknown>>; warnings: string[] } | string> {
    const now = (await call('prefs.get', {})).agentModels ?? {}
    const known = (await call('agents.detect', {})).map((s) => s.name)
    const out: Record<string, Record<string, unknown>> = { ...now }
    const warnings: string[] = []
    for (const [tool, levels] of Object.entries(change)) {
      if (!known.includes(tool)) return this.texts.notAgentCli(tool, known)
      const own: Record<string, unknown> = { ...out[tool] }
      let catalog: ModelOption[] | null | undefined
      for (const [level, choice] of Object.entries(levels)) {
        if (choice === null) delete own[level]
        else if (choice !== undefined) {
          const model = choice.model.trim()
          const effort = choice.effort?.trim()
          if (!model) return this.texts.emptyModel
          if (HIDDEN_CHARS.test(model) || HIDDEN_CHARS.test(effort ?? '')) return this.texts.modelHidden
          if (catalog === undefined) {
            const r = await call('agents.models', { tool }).catch(() => null)
            catalog = r?.supported && r.models.length ? r.models : null
          }
          if (catalog) {
            const m = listedModel(catalog, model)
            if (!m) warnings.push(this.texts.modelNotListed(tool, model))
            else if (effort && m.efforts.length && !m.efforts.includes(effort)) warnings.push(this.texts.effortNotListed(effort, model, m.efforts))
          }
          own[level] = effort ? { model, effort } : { model }
        }
      }
      if (Object.keys(own).length) out[tool] = own
      else delete out[tool]
    }
    return { models: out, warnings }
  }

  /** The id a theme file will be written under: the one named, else the one `themes.save` files its name under among the ids taken now */
  private async idOfFile(call: Calls, file: NonNullable<PreferenceChanges['themeFile']>): Promise<string> {
    const named = file.id?.trim().toLowerCase()
    if (named) return named
    const taken = new Set((await call('themes.list', {})).map((f) => f.id))
    return freeThemeId(file.name.trim(), (id) => taken.has(id))
  }

  /** The session header's action: idle sessions on an older agent CLI restart on the installed one, and the busy ones are named */
  applyVersions(): Promise<PreferencesAnswer> {
    return this.windowed(async (call) => {
      // An agent asks, not the person's own button: a session that spoke within the last minute keeps its turn (the window's button waits for nothing)
      const r = await call('agents.applyVersions', { keepQuiet: true })
      if (!r.restarted.length && !r.busy.length) return { ok: true, text: this.texts.nothingRestarted }
      return { ok: true, text: this.texts.restarted(r.restarted, r.busy) }
    })
  }

  /** The theme the model named, by id or by name, or the sentence that says what it can name instead */
  private async theme(call: Calls, ref: string): Promise<ThemeChoice | string> {
    const wanted = ref.trim()
    if (!wanted) return this.texts.themeEmpty
    if (HIDDEN_CHARS.test(wanted)) return this.texts.themeHidden
    const choices = pickableThemes(await call('themes.list', {}))
    const byId = choices.find((c) => c.id === wanted.toLowerCase())
    if (byId) return byId
    const byName = choices.filter((c) => c.name.toLowerCase() === wanted.toLowerCase())
    const [only, ...more] = byName
    if (only && more.length === 0) return only
    if (byName.length > 1) return this.texts.severalThemes(wanted, byName.map((c) => c.id))
    return this.texts.noTheme(wanted, choices)
  }

  /** The preferences card, allow or deny only (`ASSISTANT_CHANGE`): the refusal the Assistant reads, or null once allowed */
  private async ask(sessionId: string, question: string, signal: AbortSignal | undefined, stays: PreferenceStays): Promise<string | null> {
    return this.host.askChange({ sessionId, about: ASSISTANT_CHANGE, question, signal, refusals: { denied: this.texts.denied(stays), withdrawn: this.texts.withdrawn } })
  }

  /** Why a theme file to write is refused before anything is written, or null: the rules of `themes.save` (its params), and plain text */
  private themeFileRefusal(file: NonNullable<PreferenceChanges['themeFile']>): string | null {
    if (file.id !== undefined && file.id.trim() && !ThemeId.safeParse(file.id.trim()).success) return this.texts.themeFileId(file.id)
    const content = ThemeFileContent.safeParse({ name: file.name.trim(), base: file.base, tokens: file.tokens })
    if (!content.success) return this.texts.themeFileIssues(issuesOf(content.error))
    if (HIDDEN_CHARS.test(file.name) || Object.entries(file.tokens).some(([k, v]) => HIDDEN_CHARS.test(k) || HIDDEN_CHARS.test(v))) return this.texts.themeFileHidden
    if (Buffer.byteLength(formatThemeFile(content.data)) > THEME_FILE_MAX_BYTES) return this.texts.themeFileTooLarge
    return null
  }
}

