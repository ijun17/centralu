import { UPDATE_AGENT_CLIS, HIDDEN_CHARS, ASSISTANT_CHANGE, notifyPolicyOf, errorMessage, SessionId, looksOf, looksShown, type LookChoice, type PageFolder, autoCompactOf, listedModel, type AutoCompact, type ModelOption, UiPreferencesPatch, type UiPreferences, type UpdateStatus } from '@cc/protocol'
import { LAYOUTS, layoutNamed, readSidebarLayout, layoutWithoutComments, type LayoutFault } from '@cc/protocol/sidebar-layout'
import type { AskChange, LevelsAllowed } from '../sessions/port.js'
import { issuesOf, type WindowCalls, type WindowPort, withWindow } from '../sessions/window-rpc.js'
import type { FlowAnswer } from '../kernel/tool-answers.js'

export type PreferenceChanges = {
  theme?: string
  page?: string
  deletePage?: string
  idleSleepMinutes?: number | 'never'
  autoUpdate?: boolean
  updateAgentClis?: boolean
  sendWithModifierEnter?: boolean
  continueAfterLimit?: boolean
  continueOnNetwork?: boolean
  foldedGroups?: { fold?: string[]; unfold?: string[] }
  notifications?: { approval?: boolean; done?: boolean; whenFocused?: boolean; sound?: boolean }
  autoCompact?: { controlled?: boolean; share?: number; idleShare?: number; nudge?: boolean; nudgeFirst?: number; nudgeSecond?: number | null }
  agentModels?: Record<string, Partial<Record<'light' | 'standard' | 'heavy', { model: string; effort?: string } | null>>>
  sidebarLayout?: string
}

export type PutOn = { look: LookChoice | null; says: string[] | null }

export type LayoutPart = 'now' | 'rules'

export type PreferenceFacts = {
  prefs: UiPreferences
  levels: number
  looks: ReturnType<typeof looksOf>
  folder: string
  sleep: { afterMinutes: number | null } | null
  updates: UpdateStatus | null
  versions: { autoApply: boolean } | null
}

export type PreferencePart = 'appearance' | 'notifications' | 'autoCompact' | 'idleSleep' | 'autoUpdates' | 'agentVersions' | 'page'

export type PreferenceStays = 'approvalAndSound' | 'approval' | 'sound' | 'update'

export type PreferencesTexts = {
  noWindow: string
  unread(reason: string): string
  settings(f: PreferenceFacts): string
  issues(issues: string): string
  idleSleep: string
  notAgentCli(tool: string, known: readonly string[]): string
  emptyModel: string
  modelHidden: string
  notSessionId(id: string): string
  themeEmpty: string
  lookHidden: string
  severalLooks(wanted: string, ids: readonly string[]): string
  noLook(wanted: string, looks: ReturnType<typeof looksOf> & { folder: string }): string
  look(look: LookChoice, on: boolean, says: string[] | null): string
  appearance(now: UiPreferences, set: readonly string[], putOn: readonly PutOn[]): string
  modelNotListed(tool: string, model: string): string
  effortNotListed(effort: string, model: string, efforts: readonly string[]): string
  notifications(now: ReturnType<typeof notifyPolicyOf>): string
  autoCompact(now: AutoCompact): string
  idleSleepNow(afterMinutes: number | null): string
  autoUpdatesOn: string
  autoUpdates(now: Pick<UpdateStatus, 'auto' | 'autoApply'>): string
  autoUpdatesHalf(now: Pick<UpdateStatus, 'auto' | 'autoApply'>): string
  agentVersions(on: boolean): string
  shipped(look: LookChoice): string
  lookRemoved(look: LookChoice, keptAt: string, on: boolean): string
  layout(now: string | null, part: LayoutPart): string
  noSuchLayout(name: string): string
  layoutFaults(faults: readonly LayoutFault[]): string
  layoutWarnings(warnings: readonly string[]): string
  failed(part: PreferencePart, why: string): string
  answer(done: readonly string[], failed: readonly string[]): string
  denied(stays: PreferenceStays): string
  withdrawn: string
  nothingRestarted: string
  restarted(restarted: readonly string[], busy: readonly string[]): string
}

export type PreferencesMethod =
  | 'prefs.get'
  | 'prefs.set'
  | 'pages.list'
  | 'pages.remove'
  | 'pages.ask'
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

export type PreferencesFlowHost = { readonly window: WindowPort<PreferencesMethod>; readonly askChange: AskChange; readonly levelsAllowed: LevelsAllowed; readonly preferencesTexts: PreferencesTexts }

const UPDATE_CARD =
  'Turn on "Automatic updates"? From then on this computer checks for a newer Centralu, installs it by itself as soon as one is published, ' +
  'and the desktop window relaunches into it when nothing is busy, without asking again. You can turn it off in Settings, Updates.'

const UPDATE_CLIS_CARD =
  `Turn on "${UPDATE_AGENT_CLIS}"? From then on this computer and those linked to it update the agent CLIs by themselves, at startup and every six hours, ` +
  'and idle sessions restart on the new version, without asking again. You can turn it off in Settings, Updates.'

const FOLDED_GROUPS_MAX = 500

export class PreferencesFlow {
  constructor(private readonly host: PreferencesFlowHost) {}

  private get texts(): PreferencesTexts {
    return this.host.preferencesTexts
  }

  private windowed(run: (call: Calls) => Promise<FlowAnswer>): Promise<FlowAnswer> {
    return withWindow(this.host.window(), this.texts.noWindow, run)
  }

  async pagesFolder(): Promise<string> {
    return (await this.host.window()?.('pages.list', {}))?.folder ?? ''
  }

  get(page?: string, sidebarLayout?: LayoutPart): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      if (page) {
        const found = this.find(await call('pages.list', {}), page, 'page')
        if (typeof found === 'string') return { ok: false, error: found }
        const now = await call('prefs.get', {})
        return { ok: true, text: this.texts.look(found, looksShown(now).includes(found.id), await this.says(call, found)) }
      }
      const [prefs, pages, sleep, updates, versions] = await Promise.allSettled([
        call('prefs.get', {}),
        call('pages.list', {}),
        call('agents.sleepPolicy', {}),
        call('updates.status', { force: false }),
        call('agents.versions', { force: false }),
      ])
      if (prefs.status === 'rejected') return { ok: false, error: this.texts.unread(prefs.reason instanceof Error ? prefs.reason.message : String(prefs.reason)) }
      if (sidebarLayout) return { ok: true, text: this.texts.layout(prefs.value.sidebarLayout?.now ?? null, sidebarLayout) }
      const value = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === 'fulfilled' ? r.value : null)
      const { folder, files } = value(pages) ?? { folder: '', files: [] }
      const text = this.texts.settings({
        prefs: prefs.value, levels: this.host.levelsAllowed(prefs.value), looks: looksOf(files), folder, sleep: value(sleep), updates: value(updates), versions: value(versions),
      })
      return { ok: true, text }
    })
  }

  set(sessionId: string, changes: PreferenceChanges, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const patch: Record<string, unknown> = {}
      const done: string[] = []
      const failed: string[] = []
      const notes: string[] = []
      if (changes.agentModels !== undefined) {
        const merged = await this.mergedAgentModels(call, changes.agentModels)
        if (typeof merged === 'string') return { ok: false, error: merged }
        patch.agentModels = merged.models
        notes.push(...merged.warnings)
      }
      if (changes.sendWithModifierEnter !== undefined) patch.sendWithModifierEnter = changes.sendWithModifierEnter
      if (changes.continueAfterLimit !== undefined) patch.continueAfterLimit = changes.continueAfterLimit
      if (changes.continueOnNetwork !== undefined) patch.continueOnNetwork = changes.continueOnNetwork
      if (changes.foldedGroups !== undefined) {
        const keys = await this.foldedKeys(call, changes.foldedGroups)
        if (typeof keys === 'string') return { ok: false, error: keys }
        patch.foldedGroups = keys
      }
      if (changes.sidebarLayout !== undefined) {
        const given = changes.sidebarLayout.trim()
        const file = layoutNamed(given) ?? changes.sidebarLayout
        const text = layoutWithoutComments(file).trim()
        const isOwn = given === '' || text === LAYOUTS.centralu.text
        if (!isOwn && !file.includes('<')) return { ok: false, error: this.texts.noSuchLayout(given) }
        const reading = isOwn ? null : readSidebarLayout(file)
        if (reading?.ok === false) return { ok: false, error: this.texts.layoutFaults(reading.faults) }
        if (reading?.layout.warnings.length) notes.push(this.texts.layoutWarnings(reading.layout.warnings))
        const now = isOwn ? null : text
        const held = (await call('prefs.get', {})).sidebarLayout ?? { now: null, before: null }
        patch.sidebarLayout = now === held.now ? held : { now, before: held.now }
      }
      const parsed = UiPreferencesPatch.safeParse(patch)
      if (!parsed.success) return { ok: false, error: this.texts.issues(issuesOf(parsed.error)) }
      const sleep = changes.idleSleepMinutes
      if (sleep !== undefined && sleep !== 'never' && !(Number.isInteger(sleep) && sleep > 0)) {
        return { ok: false, error: this.texts.idleSleep }
      }

      const putOn = await this.chosen(call, changes)
      if (typeof putOn === 'string') return { ok: false, error: putOn }
      for (const look of putOn) Object.assign(patch, look?.base ? { themeMode: look.base, [look.base === 'dark' ? 'themeDark' : 'themeLight']: look.id } : { pages: look ? [look.id] : [] })
      const toApply = { ...parsed.data, ...UiPreferencesPatch.parse(patch) }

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
          const judged = await Promise.all(putOn.map(async (look) => ({ look, says: look && (await this.says(call, look)) })))
          return [this.texts.appearance(now, Object.keys(patch), judged), ...notes].join(' ')
        })
      }
      const switches: Record<string, boolean> = Object.fromEntries(Object.entries(changes.notifications ?? {}).filter(([, v]) => v !== undefined))
      if (switches.approval === false || switches.sound === false) {
        let current: Partial<Record<'approval' | 'sound', boolean>> = {}
        try {
          current = notifyPolicyOf(await call('prefs.get', {}))
        } catch {}
        const turning = switches.approval === false && current.approval !== false
        if (switches.approval === false && !turning) delete switches.approval
        const muting = switches.sound === false && current.sound !== false
        if (switches.sound === false && !muting) delete switches.sound
        const silences = muting && current.approval !== false
        if (turning || silences) {
          const stop = turning
            ? 'Stop the notifications that something waits for you? Centralu would no longer show a notice or play a sound when an agent waits for your approval, asks you a question, stops with an error or sends you mail, or when a program asks for your approval, ' +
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
            if (silences) delete switches.sound
          }
        }
      }
      if (Object.keys(switches).length) {
        await attempt('notifications', async () => {
          return this.texts.notifications(notifyPolicyOf(await call('prefs.set', { patch: { notifyPolicy: switches } })))
        })
      }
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
      if (changes.autoUpdate !== undefined) {
        const on = changes.autoUpdate
        let go = true
        if (on) {
          let both = false
          try {
            const before = await call('updates.status', { force: false })
            both = before.auto && before.autoApply
          } catch {}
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
            const now = await call('updates.status', { force: false }).catch(() => null)
            if (now) done.push(this.texts.autoUpdatesHalf(now))
            failed.push(this.texts.failed('autoUpdates', errorMessage(e)))
          }
        }
      }
      if (changes.updateAgentClis !== undefined) {
        const enabled = changes.updateAgentClis
        const already = enabled && (await call('agents.versions', { force: false }).then((now) => now.autoApply, () => false))
        const refused = enabled && !already ? await this.ask(sessionId, UPDATE_CLIS_CARD, signal, 'update') : null
        if (already) done.push(this.texts.agentVersions(true))
        else if (refused) failed.push(this.texts.failed('agentVersions', refused))
        else {
          await attempt('agentVersions', async () => {
            const now = await call('agents.setAutoApplyVersions', { enabled })
            return this.texts.agentVersions(now.autoApply)
          })
        }
      }

      if (changes.deletePage !== undefined) {
        const wanted = changes.deletePage
        await attempt('page', async () => {
          const found = this.find(await call('pages.list', {}), wanted, 'page')
          if (typeof found === 'string') throw new Error(found)
          const on = looksShown(await call('prefs.get', {})).includes(found.id)
          const { keptAt } = await call('pages.remove', { name: found.id })
          if (keptAt === null) throw new Error(this.texts.shipped(found))
          return this.texts.lookRemoved(found, keptAt, on)
        })
      }

      if (!done.length) return { ok: false, error: failed.join(' ') }
      return { ok: true, text: this.texts.answer(done, failed) }
    })
  }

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

  applyVersions(): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const r = await call('agents.applyVersions', { keepQuiet: true })
      if (!r.restarted.length && !r.busy.length) return { ok: true, text: this.texts.nothingRestarted }
      return { ok: true, text: this.texts.restarted(r.restarted, r.busy) }
    })
  }

  private async chosen(call: Calls, changes: PreferenceChanges): Promise<(LookChoice | null)[] | string> {
    const chosen: (LookChoice | null)[] = []
    for (const key of ['theme', 'page'] as const) {
      const wanted = changes[key]?.trim()
      if (wanted === undefined) continue
      if (wanted === '' && key === 'page') {
        chosen.push(null)
        continue
      }
      const found = this.find(await call('pages.list', {}), wanted, key)
      if (typeof found === 'string') return found
      chosen.push(found)
    }
    return chosen
  }

  private find({ folder, files }: PageFolder, ref: string, first: 'theme' | 'page'): LookChoice | string {
    const wanted = ref.trim().toLowerCase()
    if (!wanted) return this.texts.themeEmpty
    if (HIDDEN_CHARS.test(wanted)) return this.texts.lookHidden
    const { themes, pages } = looksOf(files)
    const all = first === 'theme' ? [...themes, ...pages] : [...pages, ...themes]
    const named = all.filter((c) => c.name.toLowerCase() === wanted)
    const found = all.find((c) => c.id === ref.trim()) ?? all.find((c) => c.id.toLowerCase() === wanted || c.path?.toLowerCase() === wanted) ?? (named.length === 1 ? named[0] : undefined)
    if (found) return found
    return named.length ? this.texts.severalLooks(ref.trim(), named.map((c) => c.id)) : this.texts.noLook(ref.trim(), { themes, pages, folder })
  }

  private async says(call: Calls, look: LookChoice): Promise<string[] | null> {
    return look.path === null ? [] : (await call('pages.ask', { name: look.id })).says
  }

  private async ask(sessionId: string, question: string, signal: AbortSignal | undefined, stays: PreferenceStays): Promise<string | null> {
    return this.host.askChange({ sessionId, about: ASSISTANT_CHANGE, question, signal, refusals: { denied: this.texts.denied(stays), withdrawn: this.texts.withdrawn } })
  }
}
