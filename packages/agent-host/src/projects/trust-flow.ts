import { ASSISTANT_CHANGE, UiPreferencesPatch, appCanLines, usesLines, type ExternalAppInfo, type ProjectInfo, type RpcResult, type UiPreferences } from '@cc/protocol'
import type { AskChange, LevelsAllowed } from '../sessions/port.js'
import type { LookupTexts, HostApps } from '../apps/port.js'
import { findProject, readProjects, type Projects } from './project-find.js'
import { appPlaceLabel, projectPlace, shown, shownPath, whereText } from '../kernel/place-labels.js'
import { type FlowAnswer, plainQuoted } from '../kernel/tool-answers.js'
import { issuesOf, type WindowCalls, type WindowPort, withWindow } from '../sessions/window-rpc.js'
import { refusedReason } from '../kernel/rpc-error.js'

export type AgentLimitChanges = {
  levels: number
}

export type ApprovalRuleRow = RpcResult<'approvals.rules'>[number]
export type RuleOwners = { all: Projects; sessions: Map<string, string> }
export type AppGrants = { app: ExternalAppInfo; answers: RpcResult<'apps.permissions'> | null }
type Answer = RpcResult<'apps.permissions'>[number]
export type LimitValue = { key: 'agentDepth'; value: string }

export type TrustTexts = LookupTexts & {
  noWindow: string
  denied(notDone: string): string
  withdrawn(notDone: string): string
  projects(all: Projects): string
  projectUnreachable(label: string): string
  alreadyTrusted(label: string, trusted: boolean): string
  appsNotListed(label: string): string
  trusted(label: string): string
  untrusted(label: string): string
  rules(f: { rules: readonly ApprovalRuleRow[]; owners: RuleOwners; of: string | null }): string
  noRule(id: number): string
  ruleRemoved(rule: ApprovalRuleRow, owners: RuleOwners): string
  grants(f: { apps: readonly AppGrants[]; more: number; all: Projects }): string
  noAnswer(label: string, capability: string): string
  forgot(label: string, answer: Answer): string
  limitsAsAsked(limits: readonly LimitValue[]): string
  limitsChanged(limits: readonly LimitValue[]): string
}

export type TrustMethod =
  | 'projects.list'
  | 'machines.list'
  | 'projects.setTrusted'
  | 'apps.list'
  | 'approvals.rules'
  | 'approvals.deleteRule'
  | 'sessions.list'
  | 'apps.permissions'
  | 'apps.forgetPermission'
  | 'prefs.get'
  | 'prefs.set'
type Calls = WindowCalls<TrustMethod>

export type TrustFlowHost = {
  readonly window: WindowPort<TrustMethod>
  readonly askChange: AskChange
  readonly levelsAllowed: LevelsAllowed
  readonly trustTexts: TrustTexts
}

export type ProjectApps = Pick<HostApps, 'atAdoptedFolder' | 'findApp' | 'onMachine'>

const manifestText = (text: string, max = 2000): string => plainQuoted(text, max).slice(1, -1)

function canLines(a: ExternalAppInfo, indent: string): string[] {
  if (!a.uses) {
    if (a.status === 'invalid') return [`${indent}What it can do is not known: its manifest could not be read (${manifestText(a.error ?? 'invalid', 300)}).`]
    if (a.machine) return [`${indent}What it can do is not known: its machine did not say (it runs an older Centralu).`]
  }
  return appCanLines(a.uses ? usesLines(a.uses) : []).map((l) => `${indent}${manifestText(l)}`)
}

function appLines(a: ExternalAppInfo): string[] {
  const title = a.name?.trim() ? a.name : a.appId
  const description = a.description?.trim() ? `: ${plainQuoted(a.description.trim(), 2000)}` : ''
  const out = [`- ${shown(title)} (id ${shown(a.appId)})${description}`]
  if (a.root) out.push('  This project is this app: the Assistant and your other projects can use it.')
  out.push(...canLines(a, '  '))
  return out
}

type Limit = {
  key: 'agentDepth'
  name: string
  value: (p: Partial<UiPreferences>) => string
  words: (v: string) => string
  means: string
}

const limitsOf = (levelsAllowed: LevelsAllowed): Limit[] => [
  {
    key: 'agentDepth',
    name: 'Levels of sessions in a project',
    value: (p) => String(levelsAllowed(p)),
    words: (v) => v,
    means: 'A session the person starts is level 1 and its children level 2; no session starts a child past the last level.',
  },
]

const GRANT_ROWS = 50

export class TrustFlow {
  constructor(
    private readonly host: TrustFlowHost,
    private readonly apps: () => Pick<ProjectApps, 'findApp' | 'onMachine'>,
  ) {}

  private get texts(): TrustTexts {
    return this.host.trustTexts
  }

  private windowed(run: (call: Calls) => Promise<FlowAnswer>): Promise<FlowAnswer> {
    return withWindow(this.host.window(), this.texts.noWindow, run)
  }

  listProjects(): Promise<FlowAnswer> {
    return this.windowed(async (call) => ({ ok: true, text: this.texts.projects(await readProjects(call)) }))
  }

  private async appsOf(call: Calls, p: ProjectInfo): Promise<ExternalAppInfo[] | null> {
    try {
      const apps = await call('apps.list', p.machine ? { machine: p.machine } : {})
      return apps.filter((a) => a.projectId === p.id && (a.machine ?? null) === (p.machine ?? null))
    } catch {
      return null
    }
  }

  projectTrust(caller: string, named: string, trusted: boolean, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const all = await readProjects(call)
      const found = findProject(all, named, this.texts)
      if ('error' in found) return { ok: false, error: found.error }
      const p = found.project
      const label = projectPlace(p, all.machines)
      if (p.unreachable) return { ok: false, error: this.texts.projectUnreachable(label) }
      if (p.trusted === trusted) return { ok: true, text: this.texts.alreadyTrusted(label, trusted) }
      if (!trusted) return this.untrust(call, caller, p, label, all, signal)
      const apps = await this.appsOf(call, p)
      if (!apps) return { ok: false, error: this.texts.appsNotListed(label) }
      const listed = p.machine ? ', as its machine listed them just now' : ''
      const question = [
        `Trust the project ${shown(p.name)}${whereText(p, all.machines)} at ${shownPath(p.path)}?`,
        "Trusting lets this project's apps run and its settings apply: its agents read the folder's own setting files. Trust it only if you trust the code in this folder.",
        ...(apps.length
          ? [`${apps.length === 1 ? 'Its app' : `Its ${apps.length} apps`}${listed}:`, ...apps.flatMap(appLines)]
          : [p.machine ? 'It has no app, as its machine listed them just now.' : 'It has no app.']),
      ].join('\n')
      const refused = await this.ask(caller, question, signal, 'trusted')
      if (refused) return { ok: false, error: refused }
      await call('projects.setTrusted', { projectId: p.id, trusted: true })
      return { ok: true, text: this.texts.trusted(label) }
    })
  }

  private async untrust(call: Calls, caller: string, p: ProjectInfo, label: string, all: Projects, signal?: AbortSignal): Promise<FlowAnswer> {
    const question = [
      `Take trust away from the project ${shown(p.name)}${whereText(p, all.machines)} at ${shownPath(p.path)}?`,
      "Its apps stop and attach nowhere, and its agents stop reading the folder's own setting files: any deny rules and hooks the project sets for its agents (its .claude settings and the like) then no longer apply, auto sessions included.",
      'Its idle sessions restart for it now, a busy one when its turn ends.',
    ].join('\n')
    const refused = await this.ask(caller, question, signal, 'changed')
    if (refused) return { ok: false, error: refused }
    await call('projects.setTrusted', { projectId: p.id, trusted: false })
    return { ok: true, text: this.texts.untrusted(label) }
  }

  private async rules(call: Calls): Promise<ApprovalRuleRow[]> {
    return call('approvals.rules', {})
  }

  private async owners(call: Calls): Promise<RuleOwners> {
    const [all, sessions] = await Promise.all([readProjects(call), call('sessions.list', {}).catch(() => [])])
    return { all, sessions: new Map(sessions.map((s) => [s.id, s.name])) }
  }

  listRules(named?: string): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const [rules, o] = await Promise.all([this.rules(call), this.owners(call)])
      if (!named?.trim()) return { ok: true, text: this.texts.rules({ rules, owners: o, of: null }) }
      const found = findProject(o.all, named, this.texts)
      if ('error' in found) return { ok: false, error: found.error }
      return { ok: true, text: this.texts.rules({ rules: rules.filter((r) => r.projectId === found.project.id), owners: o, of: found.project.name }) }
    })
  }

  removeRule(id: number): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const [rules, o] = await Promise.all([this.rules(call), this.owners(call)])
      const rule = rules.find((r) => r.id === id)
      if (!rule) return { ok: false, error: this.texts.noRule(id) }
      try {
        await call('approvals.deleteRule', { id })
      } catch (e) {
        if (refusedReason(e) === 'unlinked') return { ok: false, error: this.texts.noRule(id) }
        throw e
      }
      return { ok: true, text: this.texts.ruleRemoved(rule, o) }
    })
  }

  listAppGrants(named?: string, project?: string): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const [apps, all] = await Promise.all([call('apps.list', {}), readProjects(call)])
      let pool = apps
      if (named?.trim()) {
        const found = this.apps().findApp(apps, all, named, project, this.texts)
        if ('error' in found) return { ok: false, error: found.error }
        pool = [found.app]
      } else if (project?.trim()) {
        const found = findProject(all, project, this.texts)
        if ('error' in found) return { ok: false, error: found.error }
        pool = apps.filter((a) => a.projectId === found.project.id && (a.machine ?? null) === (found.project.machine ?? null))
      }
      const listed: AppGrants[] = []
      for (const app of pool.slice(0, GRANT_ROWS)) listed.push({ app, answers: await call('apps.permissions', { appId: app.appId, projectId: app.projectId, ...this.apps().onMachine(app) }).catch(() => null) })
      return { ok: true, text: this.texts.grants({ apps: listed, more: Math.max(0, pool.length - GRANT_ROWS), all }) }
    })
  }

  forgetAnswer(caller: string, named: string, project: string | undefined, capability: string, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const found = await this.namedApp(call, named, project)
      if ('error' in found) return { ok: false, error: found.error }
      const { a, all, label } = found
      const remembered = async () =>
        (await call('apps.permissions', { appId: a.appId, projectId: a.projectId, ...this.apps().onMachine(a) })).find((p) => p.capability === capability.trim())
      const answer = await remembered()
      if (!answer) return { ok: false, error: this.texts.noAnswer(label, capability.trim()) }
      if (answer.decision !== 'allow') {
        const question = [
          `Forget that you denied ${appPlaceLabel(a, all)} to ${plainQuoted(answer.text, 300)} (${shown(answer.capability)})?`,
          'The app declares it, so it can then do it without asking.',
        ].join('\n')
        const refused = await this.ask(caller, question, signal, 'forgotten')
        if (refused) return { ok: false, error: refused }
      }
      await call('apps.forgetPermission', { appId: a.appId, projectId: a.projectId, capability: answer.capability, ...this.apps().onMachine(a) })
      return { ok: true, text: this.texts.forgot(label, answer) }
    })
  }

  private async namedApp(call: Calls, named: string, project: string | undefined): Promise<{ error: string } | { a: ExternalAppInfo; all: Projects; label: string }> {
    const [apps, all] = await Promise.all([call('apps.list', {}), readProjects(call)])
    const found = this.apps().findApp(apps, all, named, project, this.texts)
    return 'error' in found ? found : { a: found.app, all, label: appPlaceLabel(found.app, all) }
  }

  setLimits(caller: string, changes: AgentLimitChanges, signal?: AbortSignal): Promise<FlowAnswer> {
    return this.windowed(async (call) => {
      const patch: Record<string, unknown> = { agentDepth: changes.levels - 1 }
      const checked = UiPreferencesPatch.safeParse(patch)
      if (!checked.success) return { ok: false, error: issuesOf(checked.error) }
      const before = await call('prefs.get', {})
      const limits = limitsOf((p) => this.host.levelsAllowed(p))
      const changed = limits.filter((l) => l.key in patch && l.value(before) !== l.value(patch as Partial<UiPreferences>))
      if (!changed.length) return { ok: true, text: this.texts.limitsAsAsked(limits.map((l) => ({ key: l.key, value: l.words(l.value(before)) }))) }
      const question = [
        'Change the limits on what agents may do?',
        ...changed.map((l) => `- ${l.name}: ${l.words(l.value(before))} → ${l.words(l.value(patch as Partial<UiPreferences>))}. ${l.means}`),
        'You can change them back in Settings.',
      ].join('\n')
      const refused = await this.ask(caller, question, signal, 'changed')
      if (refused) return { ok: false, error: refused }
      const after = await call('prefs.set', { patch: Object.fromEntries(changed.map((l) => [l.key, patch[l.key]])) })
      return { ok: true, text: this.texts.limitsChanged(changed.map((l) => ({ key: l.key, value: l.words(l.value(after)) }))) }
    })
  }

  private async ask(sessionId: string, question: string, signal: AbortSignal | undefined, notDone: string): Promise<string | null> {
    return this.host.askChange({ sessionId, about: ASSISTANT_CHANGE, question, signal, refusals: { denied: this.texts.denied(notDone), withdrawn: this.texts.withdrawn(`nothing was ${notDone}`) } })
  }
}
