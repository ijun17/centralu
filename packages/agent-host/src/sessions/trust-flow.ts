import { ASSISTANT_CHANGE, UiPreferencesPatch, appCanLines, usesLines, type ExternalAppInfo, type ProjectInfo, type RpcResult, type UiPreferences, sameApp, errorMessage } from '@cc/protocol'
import type { AgentLimitChanges, TrustRequest } from '../adapters/contract.js'
import type { CardShows, HostCards } from './host-cards.js'
import { findApp, findProject, onMachine, readProjects, type Projects, type LookupTexts } from './app-lookup.js'
import { appLabel, projectPlace, shown, shownPath, whereText } from '../place-labels.js'
import { plainQuoted } from '../tool-answers.js'
import { callWindow, issuesOf, type WindowRpc } from './window-rpc.js'
import { levelsAllowed } from './levels.js'
import { refusedReason } from '../rpc-error.js'

export type { TrustRequest }

export type TrustAnswer = { ok: true; text: string } | { ok: false; error: string }

/** One rule as Settings lists it */
export type ApprovalRuleRow = RpcResult<'approvals.rules'>[number]
/** What a rule belongs to, by name: its project, or its session */
export type RuleOwners = { all: Projects; sessions: Map<string, string> }
/** One app with the answers the person gave it, null when they could not be read */
export type AppGrants = { app: ExternalAppInfo; answers: RpcResult<'apps.permissions'> | null }
/** A remembered answer, as `apps.permissions` lists it */
type Answer = RpcResult<'apps.permissions'>[number]
/** A remembered consent of one project reaching another */
export type Consent = RpcResult<'projectConsents.list'>[number]
/** A limit as it reads: which one, and its value in words */
export type LimitValue = { key: 'agentDepth'; value: string }

/**
 * The words of the trust commands' answers, which the MCP module writes (design §10: the projects, apps and limits areas of
 * tools/centralu); the flow passes the facts. The person's cards are worded here
 */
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
  grants(f: { apps: readonly AppGrants[]; more: number; all: Projects; consents: readonly Consent[] | null }): string
  noAnswer(label: string, capability: string): string
  answerChanged(label: string, capability: string): string
  forgot(label: string, answer: Answer): string
  noConsent(f: { from: string; to: string; kind: Consent['kind'] }): string
  consentsMatch(n: number): string
  revoked(c: Consent): string
  shareUserFolder(label: string): string
  shareRoot(label: string): string
  alreadyShared(label: string, shared: boolean): string
  unshared(label: string): string
  shared(label: string): string
  limitsAsAsked(limits: readonly LimitValue[]): string
  limitsChanged(limits: readonly LimitValue[]): string
}

/** What the trust commands reach of the session manager: its cards, and the words of their answers */
export type TrustFlowHost = { readonly hostCards: Pick<HostCards, 'askHost' | 'askShowing'>; readonly trustTexts: TrustTexts }

/** A folder, quoted and escaped but not cut: the end of a path is what tells two projects apart */

/**
 * Text an app's manifest supplies (its description, the background work it declares), on one line with every control
 * and format character escaped: a manifest is text in someone's repository, and a line break or a bidi override in it
 * must not make a card read as something it does not say. Cut long enough that nothing an app declares is lost.
 */
const manifestText = (text: string, max = 2000): string => plainQuoted(text, max).slice(1, -1)

/**
 * What an app can do, as card lines (`appCanLines`, the window's words). Said only when the host said it: an app whose
 * manifest could not be read, or one a linked machine listed without `uses` (an older Centralu there), is not
 * "using nothing", and the card says it is not known.
 */
function canLines(a: ExternalAppInfo, indent: string): string[] {
  if (!a.uses) {
    if (a.status === 'invalid') return [`${indent}What it can do is not known: its manifest could not be read (${manifestText(a.error ?? 'invalid', 300)}).`]
    if (a.machine) return [`${indent}What it can do is not known: its machine did not say (it runs an older Centralu).`]
  }
  return appCanLines(a.uses ? usesLines(a.uses) : []).map((l) => `${indent}${manifestText(l)}`)
}

/** One app of a project as the trust card names it: what it is, whether it is the project, what it can do */
function appLines(a: ExternalAppInfo): string[] {
  const title = a.name?.trim() ? a.name : a.appId
  const description = a.description?.trim() ? `: ${plainQuoted(a.description.trim(), 2000)}` : ''
  const out = [`- ${shown(title)} (id ${shown(a.appId)})${description}`]
  if (a.root) out.push('  This project is this app: the Assistant and your other projects can use it.')
  out.push(...canLines(a, '  '))
  return out
}

/** One of the limits on agents (`UiPreferences`): how it reads, as the card and the answer name it */
type Limit = {
  key: 'agentDepth'
  name: string
  /** The value as compared: an absent depth is the default */
  value: (p: Partial<UiPreferences>) => string
  words: (v: string) => string
  means: string
}

const LIMITS: Limit[] = [
  {
    key: 'agentDepth',
    name: 'Levels of sessions in a project',
    // Stored as the levels below the first (levels.ts)
    value: (p) => String(levelsAllowed(p)),
    words: (v) => v,
    means: 'A session the person starts is level 1 and its children level 2; no session starts a child past the last level.',
  },
]

/** Apps as a trust or share card showed them, by label: whether each is its project's root, and what it can do */
const canOf = (apps: readonly ExternalAppInfo[], all: Projects): Map<string, string> =>
  new Map(apps.map((a) => [appLabel(a, all), JSON.stringify([!!a.root, a.uses ?? null])]))

/** How many apps `list_app_grants` reads the answers of; the rest are counted */
const GRANT_ROWS = 50

/**
 * The Assistant's trust commands (#1219, third slice): what changes what agents and apps may do. Each is the window's
 * own call through the router (`projects.list`, `projects.setTrusted`, ...), so the host checks it as it checks the
 * window, and a linked machine's project is reached the way the window reaches it.
 *
 * **Widening waits for the person; narrowing does not.** Trusting a project lets its apps run and its setting files
 * apply, so it raises a card naming the project, its folder and each app with what it can do (the window's trust
 * card's words), every time, allow or deny only (`ASSISTANT_CHANGE`). After Allow the project is read again: one
 * removed, already trusted, or whose apps changed while the card stood (a pull brought a manifest) is not what the card
 * named, and nothing is trusted. Taking trust away asks too: the project's own deny rules and blocking hooks stop
 * applying with it (`untrust`).
 */
export class TrustFlow {
  private rpc: WindowRpc | null = null

  constructor(private readonly host: TrustFlowHost) {}

  private get texts(): TrustTexts {
    return this.host.trustTexts
  }

  useRpc(rpc: WindowRpc): void {
    this.rpc = rpc
  }

  async run(sessionId: string, req: TrustRequest, signal?: AbortSignal): Promise<TrustAnswer> {
    const rpc = this.rpc
    if (!rpc) return { ok: false, error: this.texts.noWindow }
    try {
      switch (req.action) {
        case 'list_projects':
          return await this.listProjects(rpc)
        case 'project_trust':
          return await this.projectTrust(rpc, sessionId, req.project, req.trusted, signal)
        case 'list_rules':
          return await this.listRules(rpc, req.project)
        case 'remove_rule':
          return await this.removeRule(rpc, req.id)
        case 'list_app_grants':
          return await this.listAppGrants(rpc, req.app, req.project)
        case 'forget_app_answer':
          return await this.forgetAnswer(rpc, sessionId, req.app, req.project, req.capability, signal)
        case 'revoke_consent':
          return await this.revokeConsent(rpc, req.from, req.to, req.kind)
        case 'share_app':
          return await this.shareApp(rpc, sessionId, req.app, req.project, req.shared, signal)
        case 'set_limits':
          return await this.setLimits(rpc, sessionId, req.changes, signal)
      }
    } catch (e) {
      return { ok: false, error: errorMessage(e) }
    }
  }

  // ── Projects ──

  private async listProjects(rpc: WindowRpc): Promise<TrustAnswer> {
    return { ok: true, text: this.texts.projects(await readProjects(rpc)) }
  }

  /**
   * The apps of one project, as the window's catalog groups them; null when they could not be listed. A linked machine's
   * are asked of that machine alone (`apps.list` with `machine`): the merged list leaves out a machine that does not
   * answer, which would read as a project with no app, and a trust card has to name what trusting covers.
   */
  private async appsOf(rpc: WindowRpc, p: ProjectInfo): Promise<ExternalAppInfo[] | null> {
    try {
      const apps = await callWindow(rpc, 'apps.list', p.machine ? { machine: p.machine } : {})
      return apps.filter((a) => a.projectId === p.id && (a.machine ?? null) === (p.machine ?? null))
    } catch {
      return null
    }
  }

  private async projectTrust(rpc: WindowRpc, caller: string, named: string, trusted: boolean, signal?: AbortSignal): Promise<TrustAnswer> {
    const all = await readProjects(rpc)
    const found = findProject(all, named, this.texts)
    if ('error' in found) return { ok: false, error: found.error }
    const p = found.project
    const label = projectPlace(p, all.machines)
    // A machine not reachable: its row is what the hub last knew, and nothing there can be changed or listed now
    if (p.unreachable) return { ok: false, error: this.texts.projectUnreachable(label) }
    if (p.trusted === trusted) return { ok: true, text: this.texts.alreadyTrusted(label, trusted) }
    if (!trusted) return this.untrust(rpc, caller, p, label, all, signal)
    const apps = await this.appsOf(rpc, p)
    if (!apps) return { ok: false, error: this.texts.appsNotListed(label) }
    // A linked machine's apps are what it listed just now, asked of it alone
    const listed = p.machine ? ', as its machine listed them just now' : ''
    const question = [
      `Trust the project ${shown(p.name)}${whereText(p, all.machines)} at ${shownPath(p.path)}?`,
      "Trusting lets this project's apps run and its settings apply: its agents read the folder's own setting files. Trust it only if you trust the code in this folder.",
      ...(apps.length
        ? [`${apps.length === 1 ? 'Its app' : `Its ${apps.length} apps`}${listed}:`, ...apps.flatMap(appLines)]
        : [p.machine ? 'It has no app, as its machine listed them just now.' : 'It has no app.']),
    ].join('\n')
    // The card covered these apps and what each can do
    const refused = await this.ask(caller, question, signal, 'trusted', { shown: canOf(apps, all), now: async () => canOf((await this.appsOf(rpc, p)) ?? [], all) })
    if (refused) return { ok: false, error: refused }
    await callWindow(rpc, 'projects.setTrusted', { projectId: p.id, trusted: true })
    return { ok: true, text: this.texts.trusted(label) }
  }

  /**
   * Taking trust away asks too (#1325, the reviewer's decision): it is not only narrowing. An untrusted
   * project's sessions read the person's own settings only (`settingSourcesFor`), so the project's own deny rules and
   * the hooks that block tools stop applying to its agents, `auto` sessions included; and its idle sessions restart.
   */
  private async untrust(rpc: WindowRpc, caller: string, p: ProjectInfo, label: string, all: Projects, signal?: AbortSignal): Promise<TrustAnswer> {
    const question = [
      `Take trust away from the project ${shown(p.name)}${whereText(p, all.machines)} at ${shownPath(p.path)}?`,
      "Its apps stop and attach nowhere, and its agents stop reading the folder's own setting files: any deny rules and hooks the project sets for its agents (its .claude settings and the like) then no longer apply, auto sessions included.",
      'Its idle sessions restart for it now, a busy one when its turn ends.',
    ].join('\n')
    const refused = await this.ask(caller, question, signal, 'changed')
    if (refused) return { ok: false, error: refused }
    await callWindow(rpc, 'projects.setTrusted', { projectId: p.id, trusted: false })
    return { ok: true, text: this.texts.untrusted(label) }
  }

  // ── Approval rules ──
  //
  // A rule is a standing "always allow" the person gave on a card: removing one narrows what runs unasked, so it acts at
  // once, as Settings' delete does. There is no command that adds or widens one: the window has no such call either, and
  // a rule comes only from the person answering a card "always" (`ApprovalRules.rememberAlways`).

  /** The rules as Settings lists them (`approvals.rules`, linked machines' merged with their ids folded) */
  private async rules(rpc: WindowRpc): Promise<ApprovalRuleRow[]> {
    return callWindow(rpc, 'approvals.rules', {})
  }

  /** What a rule belongs to, by name: its project, or its session */
  private async owners(rpc: WindowRpc): Promise<RuleOwners> {
    const [all, sessions] = await Promise.all([readProjects(rpc), callWindow(rpc, 'sessions.list', {}).catch(() => [])])
    return { all, sessions: new Map(sessions.map((s) => [s.id, s.name])) }
  }

  private async listRules(rpc: WindowRpc, named?: string): Promise<TrustAnswer> {
    const [rules, o] = await Promise.all([this.rules(rpc), this.owners(rpc)])
    if (!named?.trim()) return { ok: true, text: this.texts.rules({ rules, owners: o, of: null }) }
    const found = findProject(o.all, named, this.texts)
    if ('error' in found) return { ok: false, error: found.error }
    return { ok: true, text: this.texts.rules({ rules: rules.filter((r) => r.projectId === found.project.id), owners: o, of: found.project.name }) }
  }

  private async removeRule(rpc: WindowRpc, id: number): Promise<TrustAnswer> {
    const [rules, o] = await Promise.all([this.rules(rpc), this.owners(rpc)])
    const rule = rules.find((r) => r.id === id)
    if (!rule) return { ok: false, error: this.texts.noRule(id) }
    try {
      await callWindow(rpc, 'approvals.deleteRule', { id })
    } catch (e) {
      // Its machine was removed since the list was read: the rule is no longer listed, as the fact says
      if (refusedReason(e) === 'unlinked') return { ok: false, error: this.texts.noRule(id) }
      throw e
    }
    return { ok: true, text: this.texts.ruleRemoved(rule, o) }
  }

  // ── App trust and grants ──
  //
  // An app's own trust follows its project's (#1141: a root app and its inner apps run when the project is trusted, and an
  // imported app is enabled by trusting its project), so trusting is `set_project_trust`. What is left: the answers the
  // person gave to an app's capability questions (asked only with a caller under safe, #2237), the remembered consents of one
  // project reaching another (revoking one makes the next reach ask again), and sharing a project app with the person's
  // other projects, which widens who can attach it and so asks.

  private async listAppGrants(rpc: WindowRpc, named?: string, project?: string): Promise<TrustAnswer> {
    const [apps, all, consents] = await Promise.all([callWindow(rpc, 'apps.list', {}), readProjects(rpc), callWindow(rpc, 'projectConsents.list', {}).catch(() => [])])
    let pool = apps
    if (named?.trim()) {
      const found = findApp(apps, all, named, project, this.texts)
      if ('error' in found) return { ok: false, error: found.error }
      pool = [found.app]
    } else if (project?.trim()) {
      const found = findProject(all, project, this.texts)
      if ('error' in found) return { ok: false, error: found.error }
      pool = apps.filter((a) => a.projectId === found.project.id && (a.machine ?? null) === (found.project.machine ?? null))
    }
    const listed: AppGrants[] = []
    for (const app of pool.slice(0, GRANT_ROWS)) listed.push({ app, answers: await callWindow(rpc, 'apps.permissions', { appId: app.appId, projectId: app.projectId, ...onMachine(app) }).catch(() => null) })
    const everything = !named?.trim() && !project?.trim()
    return { ok: true, text: this.texts.grants({ apps: listed, more: Math.max(0, pool.length - GRANT_ROWS), all, consents: everything ? consents : null }) }
  }

  /**
   * Forgetting an allow only narrows (a caller under `safe` is asked again), so it acts at once. Forgetting a deny widens
   * since #2237: what the app declares then runs unasked for every caller not under `safe`, so it waits for the person,
   * on the card every widening raises, and acts only if the deny is still there after Allow.
   */
  private async forgetAnswer(rpc: WindowRpc, caller: string, named: string, project: string | undefined, capability: string, signal?: AbortSignal): Promise<TrustAnswer> {
    const found = await this.namedApp(rpc, named, project)
    if ('error' in found) return { ok: false, error: found.error }
    const { a, all, label } = found
    const remembered = async () =>
      (await callWindow(rpc, 'apps.permissions', { appId: a.appId, projectId: a.projectId, ...onMachine(a) })).find((p) => p.capability === capability.trim())
    const answer = await remembered()
    if (!answer) return { ok: false, error: this.texts.noAnswer(label, capability.trim()) }
    if (answer.decision !== 'allow') {
      const question = [
        `Forget that you denied ${appLabel(a, all)} to ${plainQuoted(answer.text, 300)} (${shown(answer.capability)})?`,
        'The app declares it, so it can then do it without asking, unless a session set to Safe calls it.',
      ].join('\n')
      const refused = await this.ask(caller, question, signal, 'forgotten')
      if (refused) return { ok: false, error: refused }
      const now = await remembered()
      if (now?.decision !== answer.decision) return { ok: false, error: this.texts.answerChanged(label, answer.capability) }
    }
    await callWindow(rpc, 'apps.forgetPermission', { appId: a.appId, projectId: a.projectId, capability: answer.capability, ...onMachine(a) })
    return { ok: true, text: this.texts.forgot(label, answer) }
  }

  /** The app a caller names, with the projects it was found among and its label */
  private async namedApp(rpc: WindowRpc, named: string, project: string | undefined): Promise<{ error: string } | { a: ExternalAppInfo; all: Projects; label: string }> {
    const [apps, all] = await Promise.all([callWindow(rpc, 'apps.list', {}), readProjects(rpc)])
    const found = findApp(apps, all, named, project, this.texts)
    return 'error' in found ? found : { a: found.app, all, label: appLabel(found.app, all) }
  }

  private async revokeConsent(rpc: WindowRpc, from: string, to: string, kind: 'delegate' | 'apps' | 'agents'): Promise<TrustAnswer> {
    const [consents, all] = await Promise.all([callWindow(rpc, 'projectConsents.list', {}), readProjects(rpc)])
    const idOf = (named: string) => {
      const found = findProject(all, named, this.texts)
      return 'error' in found ? null : found.project.id
    }
    const match = (named: string, id: string, name: string) => named.trim() === id || idOf(named) === id || name.trim().toLowerCase() === named.trim().toLowerCase()
    const hits = consents.filter((c) => c.kind === kind && match(from, c.fromProjectId, c.fromName) && match(to, c.toProjectId, c.toName))
    if (!hits.length) return { ok: false, error: this.texts.noConsent({ from: from.trim(), to: to.trim(), kind }) }
    if (hits.length > 1) return { ok: false, error: this.texts.consentsMatch(hits.length) }
    const c = hits[0]!
    await callWindow(rpc, 'projectConsents.revoke', { fromProjectId: c.fromProjectId, toProjectId: c.toProjectId, kind: c.kind })
    return { ok: true, text: this.texts.revoked(c) }
  }

  private async shareApp(rpc: WindowRpc, caller: string, named: string, project: string | undefined, shared: boolean, signal?: AbortSignal): Promise<TrustAnswer> {
    const found = await this.namedApp(rpc, named, project)
    if ('error' in found) return { ok: false, error: found.error }
    const { a, all, label } = found
    if (!a.projectId) return { ok: false, error: this.texts.shareUserFolder(label) }
    if (a.root) return { ok: false, error: this.texts.shareRoot(label) }
    if (!!a.shared === shared) return { ok: true, text: this.texts.alreadyShared(label, shared) }
    const ref = { appId: a.appId, projectId: a.projectId }
    if (!shared) {
      await callWindow(rpc, 'apps.setShared', { ...ref, shared: false })
      return { ok: true, text: this.texts.unshared(label) }
    }
    const home = all.projects.find((x) => x.id === a.projectId)
    const question = [
      `Share the app ${appLabel(a, all)} with your other projects?`,
      'A session in another project can then find and use it, after you allow that pair of projects once.',
      ...(home && !home.trusted ? [`Its project is untrusted, so it attaches nowhere until you trust ${shown(home.name)}.`] : []),
      ...canLines(a, ''),
    ].join('\n')
    const now = async () => canOf((await callWindow(rpc, 'apps.list', {})).filter((x) => sameApp(x, a)), all)
    const refused = await this.ask(caller, question, signal, 'shared', { shown: canOf([a], all), now })
    if (refused) return { ok: false, error: refused }
    await callWindow(rpc, 'apps.setShared', { ...ref, shared: true })
    return { ok: true, text: this.texts.shared(label) }
  }

  // ── The limits on agents ──
  //
  // How many levels of sessions may start agents. No limit counts sessions running at once (design §6: a warning only).
  // It bounds what agents do and cost, the Assistant's own children included, so every
  // change asks, either way: the card names each limit with what it is and what it becomes, and after Allow the host
  // reads them again and changes nothing when one moved while the card stood.

  private async setLimits(rpc: WindowRpc, caller: string, changes: AgentLimitChanges, signal?: AbortSignal): Promise<TrustAnswer> {
    // The stored preference counts the levels below the first
    const patch: Record<string, unknown> = { agentDepth: changes.levels - 1 }
    // The window's own check of the values, before any card
    const checked = UiPreferencesPatch.safeParse(patch)
    if (!checked.success) return { ok: false, error: issuesOf(checked.error) }
    const before = await callWindow(rpc, 'prefs.get', {})
    const changed = LIMITS.filter((l) => l.key in patch && l.value(before) !== l.value(patch as Partial<UiPreferences>))
    if (!changed.length) return { ok: true, text: this.texts.limitsAsAsked(LIMITS.map((l) => ({ key: l.key, value: l.words(l.value(before)) }))) }
    const question = [
      'Change the limits on what agents may do?',
      ...changed.map((l) => `- ${l.name}: ${l.words(l.value(before))} → ${l.words(l.value(patch as Partial<UiPreferences>))}. ${l.means}`),
      'You can change them back in Settings.',
    ].join('\n')
    // A limit the person changed in Settings while the card stood is not overwritten
    const values = (prefs: Partial<UiPreferences>) => new Map(changed.map((l) => [l.name, String(l.value(prefs))]))
    // A read to compare with what the card showed, not what the card asks for: `prefs.set` below is
    const now = async () => values(await callWindow(rpc, 'prefs.get', {}))
    const refused = await this.ask(caller, question, signal, 'changed', { shown: values(before), now })
    if (refused) return { ok: false, error: refused }
    const after = await callWindow(rpc, 'prefs.set', { patch: Object.fromEntries(changed.map((l) => [l.key, patch[l.key]])) as UiPreferencesPatch })
    return { ok: true, text: this.texts.limitsChanged(changed.map((l) => ({ key: l.key, value: l.words(l.value(after)) }))) }
  }

  // ── The card ──

  /** The trust card, allow or deny only (`ASSISTANT_CHANGE`): the refusal the Assistant reads, or null once allowed */
  private async ask(sessionId: string, question: string, signal: AbortSignal | undefined, notDone: string, shows?: CardShows): Promise<string | null> {
    const detail = { kind: 'other' as const, about: ASSISTANT_CHANGE, raw: question }
    const decision = shows ? await this.host.hostCards.askShowing(sessionId, detail, signal, { alwaysAsk: true }, shows) : await this.host.hostCards.askHost(sessionId, detail, signal, { alwaysAsk: true })
    if (typeof decision === 'object' && decision !== null) return decision.error
    if (decision === 'deny') return this.texts.denied(notDone)
    if (decision === null) return this.texts.withdrawn(`nothing was ${notDone}`)
    return null
  }
}
