import { ApprovalDetail, isUnknownCard } from '@cc/protocol'
import { qualify } from './machine-ids.js'
import { isObj, type Obj } from '../kernel/json-value.js'
import { PERSON, appAddress, inHubTerms, parseAddress } from '../kernel/address.js'

export const onMachine = (name: string, machine: string): string => `${name} on ${machine}`

export type MailTerms = { hub: string; own: string | null; computer: () => string; party?: (address: string) => { name: string; state: string | null } | undefined }

class CrossMachineError extends Error {
  readonly code = 'internal'
  constructor(what: string, machine: string) {
    super(`${what} belongs to another machine than ${machine}; one call reaches one machine`)
  }
}

export class Qualifier {
  constructor(
    readonly machine: string,
    private readonly ownerOf?: (sessionId: string) => string | undefined,
    private readonly hubId?: () => string | undefined,
  ) {}

  private readonly prefix = (): string => `${this.machine}.`

  mail: MailTerms | null = null

  private readonly unread = new Set<string>()

  private noteCard(sessionId: unknown, requestId: unknown, detail: unknown): void {
    if (typeof sessionId !== 'string' || typeof requestId !== 'string') return
    if (isUnknownCard(ApprovalDetail.parse(detail))) this.unread.add(`${sessionId}\u0000${requestId}`)
  }

  unreadCard(sessionId: unknown, requestId: unknown): boolean {
    return typeof sessionId === 'string' && typeof requestId === 'string' && this.unread.has(`${sessionId}\u0000${requestId}`)
  }

  id(value: string): string {
    return qualify(this.machine, value)
  }

  maybeId<T>(value: T): T | string {
    return typeof value === 'string' ? this.id(value) : value
  }

  owns(value: unknown): boolean {
    return typeof value === 'string' && value.startsWith(this.prefix())
  }

  strip(value: unknown, what: string): string {
    if (typeof value !== 'string' || !this.owns(value)) throw new CrossMachineError(what, this.machine)
    return value.slice(this.prefix().length)
  }

  stripMaybe(value: unknown, what: string): unknown {
    return value === null || value === undefined ? value : this.strip(value, what)
  }

  session(s: unknown): unknown {
    if (!isObj(s)) return s
    if (isObj(s.pendingApproval)) this.noteCard(s.id, s.pendingApproval.requestId, s.pendingApproval.detail)
    const id = this.maybeId(s.id)
    const owner = typeof id === 'string' ? this.ownerOf?.(id) : undefined
    return {
      ...s,
      id,
      projectId: this.maybeId(s.projectId),
      parentSessionId: this.maybeId(s.parentSessionId),
      ...(owner ? { askedBy: owner } : 'askedBy' in s ? { askedBy: this.maybeId(s.askedBy) } : {}),
      scopeSessionIds: Array.isArray(s.scopeSessionIds) ? s.scopeSessionIds.map((x) => this.maybeId(x)) : s.scopeSessionIds,
      machine: this.machine,
    }
  }

  sessions(list: unknown): unknown {
    return Array.isArray(list) ? list.map((s) => this.session(s)) : list
  }

  sessionResult(r: unknown): unknown {
    return isObj(r) ? { ...r, session: this.session(r.session) } : r
  }

  project(p: unknown): unknown {
    if (!isObj(p)) return p
    const { placeOf, ...rest } = p
    const manager = p.worktreeManager
    const ours = isObj(placeOf) && typeof placeOf.hubId === 'string' && placeOf.hubId === this.hubId?.() ? { placeOf } : {}
    return {
      ...rest,
      ...ours,
      git: p.trusted === true ? p.git : null,
      id: this.maybeId(p.id),
      worktreeManager: isObj(manager) ? { ...manager, sessionId: this.maybeId(manager.sessionId) } : manager,
      machine: this.machine,
    }
  }

  projects(list: unknown): unknown {
    return Array.isArray(list) ? list.map((p) => this.project(p)) : list
  }

  terminal(t: unknown): unknown {
    return isObj(t) ? { ...t, terminalId: this.maybeId(t.terminalId) } : t
  }

  run(r: unknown): unknown {
    return isObj(r) ? { ...r, runId: this.maybeId(r.runId) } : r
  }

  message(m: unknown): unknown {
    if (!isObj(m)) return m
    return { ...m, sessionId: this.maybeId(m.sessionId), payload: this.payload(m.payload) }
  }

  messages(list: unknown): unknown {
    return Array.isArray(list) ? list.map((m) => this.message(m)) : list
  }

  private payload(p: unknown): unknown {
    if (!isObj(p)) return p
    const out: Obj = { ...p }
    if (typeof p.sessionId === 'string') out.sessionId = this.id(p.sessionId)
    if (isObj(p.from) && typeof p.from.sessionId === 'string') out.from = { ...p.from, sessionId: this.id(p.from.sessionId) }
    if (typeof p.fromSessionId === 'string') out.fromSessionId = this.id(p.fromSessionId)
    if (isObj(p.fromApp)) out.fromApp = { ...p.fromApp, projectId: this.maybeId(p.fromApp.projectId) }
    if ('projectId' in p) out.projectId = this.maybeId(p.projectId)
    if (typeof p.instanceId === 'string') out.instanceId = this.id(p.instanceId)
    if (isObj(p.detail)) out.detail = this.approvalDetail(p.detail)
    if (p.type === 'notice' && 'mail' in p) out.mail = this.delivered(p.mail)
    return out
  }

  private delivered(mail: unknown): unknown {
    return Array.isArray(mail) ? mail.map((d: unknown) => (isObj(d) ? { ...d, messageId: this.maybeId(d.messageId) } : d)) : mail
  }

  approvalDetail(d: unknown): unknown {
    if (!isObj(d)) return d
    if (d.kind === 'project_access') {
      const side = (x: unknown) => (isObj(x) ? { ...x, id: this.maybeId(x.id) } : x)
      return { ...d, from: side(d.from), to: side(d.to) }
    }
    if (d.kind === 'agent_start' && isObj(d.project)) return { ...d, project: { ...d.project, id: this.maybeId(d.project.id) } }
    return d
  }

  trashed(t: unknown): unknown {
    if (!isObj(t)) return t
    return {
      ...t,
      id: this.maybeId(t.id),
      project: isObj(t.project) ? { ...t.project, id: this.maybeId(t.project.id) } : t.project,
      machine: this.machine,
    }
  }

  trashedRun(t: unknown): unknown {
    if (!isObj(t)) return t
    return { ...t, app: isObj(t.app) ? { ...t.app, projectId: this.maybeId(t.app.projectId) } : t.app, machine: this.machine }
  }

  subagentSteps(t: unknown): unknown {
    if (!isObj(t)) return t
    return {
      ...t,
      sessionId: this.maybeId(t.sessionId),
      project: isObj(t.project) ? { ...t.project, id: this.maybeId(t.project.id) } : t.project,
      machine: this.machine,
    }
  }

  app(a: unknown): unknown {
    return isObj(a) ? { ...a, projectId: this.maybeId(a.projectId), ...(Array.isArray(a.usedIn) ? { usedIn: a.usedIn.map((p: unknown) => this.maybeId(p)) } : {}), machine: this.machine } : a
  }

  report(r: unknown): unknown {
    return isObj(r) ? { ...r, sessionId: this.maybeId(r.sessionId), projectId: this.maybeId(r.projectId), machine: this.machine } : r
  }

  schedule(r: unknown): unknown {
    if (!isObj(r)) return r
    const party = (p: unknown) => (isObj(p) ? { ...p, sessionId: this.maybeId(p.sessionId), projectId: this.maybeId(p.projectId) } : p)
    const run = (x: unknown) => (isObj(x) ? { ...x, sessionId: this.maybeId(x.sessionId), mailId: this.maybeId(x.mailId) } : x)
    return { ...r, id: this.maybeId(r.id), to: party(r.to), by: party(r.by), runs: Array.isArray(r.runs) ? r.runs.map(run) : r.runs, machine: this.machine }
  }

  hits(list: unknown): unknown {
    return Array.isArray(list) ? list.map((h) => (isObj(h) ? { ...h, sessionId: this.maybeId(h.sessionId) } : h)) : list
  }

  inlineView(v: unknown): unknown {
    return isObj(v) ? { ...v, projectId: this.maybeId(v.projectId), instanceId: this.maybeId(v.instanceId) } : v
  }

  appRun(r: unknown): unknown {
    return isObj(r)
      ? { ...r, projectId: this.maybeId(r.projectId), callerSessionId: this.maybeId(r.callerSessionId), sessionId: this.maybeId(r.sessionId) }
      : r
  }

  externalSessions(r: unknown): unknown {
    if (!isObj(r) || !Array.isArray(r.sessions)) return r
    return { ...r, sessions: r.sessions.map((s) => (isObj(s) ? { ...s, importedAs: this.maybeId(s.importedAs) } : s)) }
  }

  errorBundles(r: unknown): unknown {
    if (!isObj(r)) return r
    const bundle = (b: unknown): unknown =>
      isObj(b) && isObj(b.denied) ? { ...b, denied: { ...b.denied, projectId: this.maybeId(b.denied.projectId) } } : b
    return { ...r, latest: bundle(r.latest), recent: Array.isArray(r.recent) ? r.recent.map(bundle) : r.recent }
  }

  openedView(v: unknown): unknown {
    return isObj(v) ? { ...v, instanceId: this.maybeId(v.instanceId) } : v
  }

  viewDocument(d: unknown): unknown {
    return isObj(d) ? { ...d, projectId: this.maybeId(d.projectId) } : d
  }

  mailParty(p: unknown): unknown {
    const t = this.mail
    if (!isObj(p) || typeof p.address !== 'string' || !t) return p
    const address = inHubTerms(p.address, t.hub, t.own === null ? undefined : { host: t.own, id: this.machine })
    if (address === PERSON) return { ...p, address, kind: 'person', sessionId: null, name: null, state: null }
    const named = parseAddress(address)
    if (address !== p.address && named?.kind === 'session') {
      return { ...p, address, sessionId: named.sessionId, name: typeof p.name === 'string' ? onMachine(p.name, t.computer()) : p.name }
    }
    if (named?.kind === 'session' && named.host === t.hub) return { ...p, name: null, state: null, ...t.party?.(address) }
    const app = parseAddress(p.address)
    return app?.kind === 'app' && app.host === t.own ? { ...p, address: appAddress(t.hub, this.id(app.projectId), app.appId) } : p
  }

  mailOpened(v: unknown): unknown {
    if (!isObj(v)) return v
    return { ...v, mail: this.mailItem(v.mail), chain: Array.isArray(v.chain) ? v.chain.map((m) => this.mailItem(m)) : v.chain }
  }

  mailPeeked(v: unknown): unknown {
    return isObj(v) ? { ...v, mail: this.mailItem(v.mail) } : v
  }

  private mailItem(x: unknown): unknown {
    return isObj(x) ? { ...x, sender: this.mailParty(x.sender), to: this.mailParty(x.to) } : x
  }

  event(e: unknown): Obj | null {
    if (!isObj(e) || typeof e.type !== 'string') return null
    const sid = typeof e.sessionId === 'string' ? this.id(e.sessionId) : undefined
    const base: Obj = { ...e, ...(sid !== undefined ? { sessionId: sid } : {}) }
    switch (e.type) {
      case 'update_status':
      case 'update_apply_request':
      case 'update_apply_go':
      case 'pages_changed':
      case 'page_question':
      case 'prefs_changed':
      case 'grid_changed':
      case 'app_state_changed':
      case 'agent_versions':
      case 'assistant_proposals_changed':
        return null
      case 'error':
        return sid === undefined ? null : base
      case 'mail_changed': {
        const { arrived: _arrived, ...rest } = base
        return { ...rest, toPerson: false }
      }
      case 'session_created':
        return { ...base, session: this.session(e.session) }
      case 'user_message': {
        const out = { ...base }
        if (isObj(e.from) && typeof e.from.sessionId === 'string') out.from = { ...e.from, sessionId: this.id(e.from.sessionId) }
        if (isObj(e.fromApp)) out.fromApp = { ...e.fromApp, projectId: this.maybeId(e.fromApp.projectId) }
        return out
      }
      case 'state_change': {
        const o = e.origin
        if (!isObj(o) || !isObj(o.from) || typeof o.from.sessionId !== 'string') return base
        return { ...base, origin: { ...o, from: { ...o.from, sessionId: this.id(o.from.sessionId) } } }
      }
      case 'handoff':
        return { ...base, fromSessionId: this.maybeId(e.fromSessionId) }
      case 'session_handed_off':
        return { ...base, to: this.maybeId(e.to) }
      case 'notice':
        return 'mail' in e ? { ...base, mail: this.delivered(e.mail) } : base
      case 'session_owner':
        return { ...base, askedBy: (sid !== undefined ? this.ownerOf?.(sid) : undefined) ?? this.maybeId(e.askedBy), parentSessionId: this.maybeId(e.parentSessionId) }
      case 'approval_request':
        this.noteCard(e.sessionId, e.requestId, e.detail)
        return { ...base, detail: this.approvalDetail(e.detail) }
      case 'approval_resolved':
        if (typeof e.sessionId === 'string' && typeof e.requestId === 'string') this.unread.delete(`${e.sessionId}\u0000${e.requestId}`)
        return base
      case 'miniapp_view':
        return { ...base, projectId: this.maybeId(e.projectId), instanceId: this.maybeId(e.instanceId) }
      case 'miniapp_state_changed':
        return {
          ...base,
          projectId: this.maybeId(e.projectId),
          ...(isObj(e.cause) ? { cause: { ...e.cause, instanceId: this.maybeId(e.cause.instanceId) } } : {}),
        }
      case 'miniapp_runs_changed':
      case 'fs_changed':
        return { ...base, projectId: this.maybeId(e.projectId) }
      case 'miniapps_changed':
      case 'reports_changed':
      case 'schedules_changed':
        return base
      case 'projects_changed':
        return typeof e.added === 'string' ? { ...base, added: this.maybeId(e.added) } : base
      default:
        return sid === undefined ? null : base
    }
  }
}
