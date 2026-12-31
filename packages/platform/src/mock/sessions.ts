import type { Attachment, SessionInfo, MessageImage, RpcParams, RpcResult } from '@cc/protocol/client'
import { DEFAULT_AUTO_COMPACT, isRecord, STARRED_REFUSAL, oneLineText, SUBAGENT_STEPS_PAGE, wireSegments, displayName, FORMAT_CHARS, SESSION_NAME_HIDDEN, lossWithoutStop, stopSeen } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import { mockSessionInfo } from './session-info.js'
import type { MockClock } from './clock.js'
import type { SessionStore } from './session-store.js'
import type { ProjectStore } from './project-store.js'
import type { ExternalSessionsMock } from './external-sessions.js'
import type { TrashMock } from './trash.js'
import { CENTRALU, mockSessionParty, type MailMock } from './mail.js'
import { putInOrder } from './projects.js'
import type { Emit } from './event-bus.js'
import { mockError } from './mock-error.js'

const autoName = (text: string) => oneLineText(text, 40)
const MOCK_LOSS = 'A session it started owes it a report; it will not be told, and the report is dropped.'

function validBranchName(name: string): boolean {
  if (!name || name === '@' || name.startsWith('-')) return false
  if ([...name].some((c) => c <= ' ' || c === '\x7f') || /[~^:?*[\\]/.test(name) || name.includes('..') || name.includes('@{') || name.includes('//')) return false
  if (name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) return false
  return wireSegments(name).every((part) => !part.startsWith('.') && !part.endsWith('.lock'))
}

export class SessionsMock {
  readonly unresumable = new Set<string>()
  readonly cannotOpen = new Map<string, 'conversation' | 'folder'>()

  private refusedWake(sessionId: string): { reason: string; cannotOpen?: 'conversation' | 'folder' } | null {
    const cannotOpen = this.cannotOpen.get(sessionId)
    return cannotOpen || this.unresumable.has(sessionId) ? { reason: 'This session cannot be resumed', ...(cannotOpen ? { cannotOpen } : {}) } : null
  }
  readonly savedAttachments: Attachment[] = []
  readonly savedSecrets: { sessionId: string; file: string; value: string }[] = []
  secretRefusal: string | null = null
  readonly sentAttachments: Attachment[] = []
  readonly attachmentData = new Map<string, string>()
  restarted: string[] = []

  lastCreateParams: RpcParams<'agents.createSession'> | null = null
  readonly createParamsLog: RpcParams<'agents.createSession'>[] = []
  mockWorktreeDirty = false
  mockWorktree: Pick<NonNullable<RpcResult<'agents.worktreeStatus'>>, 'commits' | 'stays'> = {}
  readonly messageImages = new Map<string, MessageImage>()
  readonly messageImageCalls: { sessionId: string; path: string }[] = []
  resumeCalls: string[] = []
  wakeDelayMs = 0
  private async wakeUp(sessionId: string): Promise<void> {
    if (this.wakeDelayMs > 0) await new Promise((r) => setTimeout(r, this.wakeDelayMs))
    const s = this.store.sessions.get(sessionId)
    if (!s || s.live) return
    s.live = true
    this.emit({ type: 'session_live', sessionId, live: true })
  }
  readonly agents: Pick<HostCalls['agents'], 'createSession' | 'send' | 'sent' | 'switchTool' | 'autoCompact' | 'worktreeStatus' | 'deleteSession' | 'archiveIfAtRest' | 'archiveLosses' | 'updateSettings' | 'restartSession' | 'resumeSession'> = {
    createSession: async (params) => {
      this.lastCreateParams = params
      this.createParamsLog.push(params)
      if (params.worktree) this.checkWorktree(params)
      const held = this.projectStore.list.find((p) => p.id === params.projectId)
      if (held && !held.trusted) {
        throw mockError(`Could not start ${params.tool} session: Project "${held.name}" is not trusted, so starting sessions is refused — trust it from the project menu.`)
      }
      const id = `mock-session-${this.clock.next()}`
      const worktree = params.worktree
        ? {
            path: `/mock/worktrees/${id}`,
            branch: params.worktreeBranch?.trim() || `centralu/${id.slice(-8)}`,
          }
        : null
      const parentSessionId: string | null = null
      const info: SessionInfo = mockSessionInfo({
        id,
        projectId: params.projectId,
        tool: params.tool,
        externalId: params.resumeExternalId ?? `ext-${id}`,
        worktree,
        parentSessionId,
        effort: params.effort ?? null,
        verbosity: params.verbosity ?? null,
        serviceTier: params.serviceTier ?? null,
        name:
          (params.worktreeBranch?.trim() || undefined) ??
          (params.initialPrompt ? autoName(params.initialPrompt) : undefined) ??
          worktree?.branch ??
          'New session',
        autoNamed: !params.worktreeBranch?.trim(),
        createdAt: this.clock.now(),
        model: params.model ?? null,
        starred: true,
        importedFrom: params.resumeExternalId ?? null,
      })
      this.store.sessions.set(id, info)
      const owner = this.projectStore.list.find((p) => p.id === params.projectId)
      if (owner && (owner.defaultTool !== params.tool || this.projectStore.lastPicked !== params.tool)) {
        owner.defaultTool = params.tool
        this.projectStore.lastPicked = params.tool
        this.emit({ type: 'projects_changed' })
      }
      this.emit({ type: 'session_created', sessionId: id, session: structuredClone(info) })
      if (params.resumeExternalId) {
        const history = this.externalSessionsMock.externalHistory.get(params.resumeExternalId) ?? []
        for (const h of history) {
          const seq = (this.store.messages.get(id)?.length ?? 0) + 1
          this.store.pushMessage({
            sessionId: id,
            seq,
            role: h.role,
            kind: 'text',
            payload: { text: h.text },
            ts: this.clock.now(),
          })
          info.lastSeq = seq
        }
        const firstUser = history.find((h) => h.role === 'user')
        const listed = this.externalSessionsMock.externalSessions.sessions.find((s) => s.externalId === params.resumeExternalId)
        if (listed) info.name = listed.title
        else if (firstUser) info.name = autoName(firstUser.text)
      }
      if (params.handoff) {
        const seq = (this.store.messages.get(id)?.length ?? 0) + 1
        const { from, note } = params.handoff
        this.store.pushMessage({
          sessionId: id,
          seq,
          role: 'system',
          kind: 'marker',
          payload: { type: 'handoff', sessionId: id, seq, from, note },
          ts: this.clock.now(),
        })
        info.lastSeq = seq
        this.emit({ type: 'handoff', sessionId: id, seq, from })
      }
      if (params.initialPrompt) {
        const messageId = this.mailMock.seed({ from: CENTRALU, to: mockSessionParty(id, info.name), body: `[Centralu] Notice: ${params.initialPrompt}`, needsReply: false })
        this.emit({ type: 'notice', sessionId: id, level: 'info', from: 'Centralu', label: 'mail', text: '1 message from Centralu', mail: [{ messageId }] })
        if (info.autoNamed && info.name === 'New session') {
          info.name = autoName(params.initialPrompt)
          this.emit({ type: 'session_title', sessionId: id, title: info.name, auto: true })
        }
        this.emit({ type: 'state_change', sessionId: id, state: 'working' })
      }
      return info
    },
    send: async ({ sessionId, text, attachments, id }) => {
      if (attachments?.length) this.sentAttachments.push(...attachments)
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError('Session not found', 'session_not_found')
      if (!s.live) {
        if (this.unresumable.has(sessionId)) {
          throw mockError('Could not resume the conversation: this session cannot be resumed', 'session_not_found')
        }
        await this.wakeUp(sessionId)
      }
      const seq = (this.store.messages.get(sessionId)?.length ?? 0) + 1
      if (s.autoNamed && s.name === 'New session') {
        s.name = autoName(text)
        this.emit({ type: 'session_title', sessionId, title: s.name, auto: true })
      }
      if (s.interruption?.undelivered) this.emit({ type: 'interruption', sessionId, interruption: null })
      this.emit({ type: 'user_message', sessionId, seq, text, ...(attachments?.length ? { attachments } : {}), ...(id ? { inputId: id } : {}) })
      const row = this.store.messages.get(sessionId)?.at(-1)
      if (row && attachments?.length) {
        const stored = attachments.map((a) => (a.kind === 'image' && this.attachmentData.has(a.path) ? { ...a, data: this.attachmentData.get(a.path) } : a))
        row.payload = { ...(isRecord(row.payload) ? row.payload : {}), attachments: stored }
      }
      this.emit({ type: 'state_change', sessionId, state: 'working' })
    },
    sent: async ({ sessionId, id, after }) => {
      const row = this.store.messages.get(sessionId)?.find((m) => m.seq > after && isRecord(m.payload) && m.payload.inputId === id)
      return { seq: row?.seq ?? null }
    },
    switchTool: async ({ sessionId, tool }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError('Session not found', 'session_not_found')
      const next = {
        ...s,
        tool,
        externalId: null,
        importedFrom: null,
        live: false,
        model: null,
        effort: null,
        verbosity: null,
        serviceTier: null,
      }
      this.store.sessions.set(sessionId, next)
      if (s.interruption) this.emit({ type: 'interruption', sessionId, interruption: lossWithoutStop(s.interruption) })
      this.emit({ type: 'state_change', sessionId, state: 'idle', reason: 'tool_changed' })
      return next
    },
    autoCompact: async ({ sessionId }) => {
      const c = DEFAULT_AUTO_COMPACT
      const window = this.store.sessions.get(sessionId)?.context?.window ?? null
      return { controlled: c.controlled, share: c.share, tokens: c.controlled && window ? Math.round(window * c.share) : null, taken: true }
    },
    worktreeStatus: async ({ sessionId }) => {
      const s = this.store.sessions.get(sessionId) ?? this.trashMock.trashBin.get(sessionId)?.session
      if (!s?.worktree) return null
      return { ...s.worktree, dirty: this.mockWorktreeDirty, changedFiles: this.mockWorktreeDirty ? 2 : 0, ...this.mockWorktree }
    },
    deleteSession: async ({ sessionId, worktree, deleteExternal = false }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) {
        this.emit({ type: 'session_deleted', sessionId })
        return { ok: true }
      }
      if (s.starred) throw mockError(STARRED_REFUSAL)
      const goes = !!s.worktree && worktree !== 'keep' && (worktree === 'delete' || !this.mockWorktreeDirty)
      this.trashMock.moveToTrash(sessionId, goes, deleteExternal)
      return { ok: true, ...(goes ? { folder: 'deleted' as const } : {}) }
    },
    archiveIfAtRest: async ({ sessionId, deleteExternal = false }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) return { archived: false as const, asks: [] }
      if (s.starred) throw mockError(STARRED_REFUSAL)
      if (s.askedBy) return { archived: false as const, asks: [MOCK_LOSS] }
      this.trashMock.moveToTrash(sessionId, false, deleteExternal)
      return { archived: true as const }
    },
    archiveLosses: async ({ sessionId }) => ({ asks: this.store.sessions.get(sessionId)?.askedBy ? [MOCK_LOSS] : [] }),
    updateSettings: async ({ sessionId, ...s }) => {
      const sess = this.store.sessions.get(sessionId)
      if (!sess) throw mockError('Session not found', 'session_not_found')
      if (s.model !== undefined) sess.model = s.model
      if (s.effort !== undefined) sess.effort = s.effort
      if (s.verbosity !== undefined) sess.verbosity = s.verbosity
      if (s.serviceTier !== undefined) sess.serviceTier = s.serviceTier
      const at = sess.projectId ? this.projectStore.list.findIndex((p) => p.id === sess.projectId) : -1
      const owner = at === -1 ? undefined : this.projectStore.list[at]
      if ((s.model !== undefined || s.effort !== undefined) && owner) {
        const before = owner.defaultModels[sess.tool]
        this.projectStore.list[at] = { ...owner, defaultModels: { ...owner.defaultModels, [sess.tool]: { model: sess.model, effort: sess.effort } } }
        if ((before?.model ?? null) !== (sess.model || null) || (before?.effort ?? null) !== (sess.effort || null)) this.emit({ type: 'projects_changed' })
      }
      this.emit({
        type: 'settings_changed',
        sessionId,
        model: sess.model,
        effort: sess.effort,
        verbosity: sess.verbosity,
        serviceTier: sess.serviceTier,
        person: true,
      })
      return { ...sess }
    },
    restartSession: async ({ sessionId }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError('Session not found', 'session_not_found')
      this.restarted.push(sessionId)
      const refused = this.refusedWake(sessionId)
      if (refused) return { session: { ...s }, resumed: false, ...refused }
      s.live = true
      this.emit({ type: 'state_change', sessionId, state: 'idle', reason: 'resumed' })
      return { session: { ...s }, resumed: true }
    },
    resumeSession: async ({ sessionId }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError('Session not found', 'session_not_found')
      this.resumeCalls.push(sessionId)
      const refused = this.refusedWake(sessionId)
      if (refused) return { session: { ...s }, resumed: false, ...refused }
      if (!s.live) await this.wakeUp(sessionId)
      this.emit({ type: 'state_change', sessionId, state: 'idle', reason: 'resumed' })
      return { session: { ...s }, resumed: true }
    },
  }

  readonly attachments: HostCalls['attachments'] = {
    save: async ({ sessionId, name, mime, dataBase64 }) => {
      const att = {
        kind: mime.startsWith('image/') ? ('image' as const) : ('file' as const),
        path: `/tmp/attachments/${sessionId}/${name}`,
        name,
        mime,
        bytes: dataBase64.length,
      }
      this.savedAttachments.push(att)
      this.attachmentData.set(att.path, dataBase64)
      return att
    },
  }

  readonly secrets: HostCalls['secrets'] = {
    save: async ({ sessionId, file, value }) => {
      if (this.secretRefusal) throw mockError(this.secretRefusal, 'refused')
      this.savedSecrets.push({ sessionId, file, value })
      return { path: `/tmp/secrets/${file}` }
    },
  }

  readonly sessions: Pick<HostCalls['sessions'], 'reorder' | 'rename' | 'setStarred' | 'markRead' | 'stopContinue' | 'clearError' | 'list'> = {
    reorder: async ({ projectId, orderedIds }) => {
      const all = [...this.store.sessions.values()]
      const mine = putInOrder(all.filter((s) => s.projectId === projectId), orderedIds)
      let k = 0
      const next = all.map((s) => (s.projectId === projectId ? (mine[k++] ?? s) : s))
      this.store.sessions = new Map(next.map((s) => [s.id, s] as const))
      return next.map((s) => ({ ...s }))
    },
    rename: async ({ sessionId, name }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      if (FORMAT_CHARS.test(name)) throw mockError(SESSION_NAME_HIDDEN)
      const next = displayName(name)
      if (!next) throw mockError('Session name cannot be empty')
      s.name = next
      s.autoNamed = false
      this.emit({ type: 'session_title', sessionId, title: next, auto: false })
    },
    setStarred: async ({ sessionId, starred }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw mockError(`Session not found: ${sessionId}`, 'session_not_found')
      if ((s.starred ?? false) === starred) return
      s.starred = starred
      this.emit({ type: 'session_starred', sessionId, starred })
    },
    markRead: async ({ sessionId, ...mark }) => {
      const s = this.store.sessions.get(sessionId)
      const interruption = s && stopSeen(s, mark)
      if (interruption) this.emit({ type: 'interruption', sessionId, interruption })
    },
    stopContinue: async ({ sessionId }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw new Error(`No session ${sessionId}`)
      const i = s.interruption
      if (!i?.autoContinue) return { ok: true, stopped: false }
      const { autoContinue: _, ...stop } = i
      s.interruption = stop
      this.emit({ type: 'interruption', sessionId, interruption: stop })
      return { ok: true, stopped: true }
    },
    clearError: async ({ sessionId, ...mark }) => {
      const s = this.store.sessions.get(sessionId)
      if (!s) throw new Error(`No session ${sessionId}`)
      await this.sessions.markRead({ sessionId, ...mark })
      const newer = s.state === 'error' && s.lastSeq > mark.seq
      if (s.state !== 'error' || newer) return { ok: true, cleared: false, newer }
      s.state = 'idle'
      this.emit({ type: 'state_change', sessionId, state: 'idle', reason: 'error_cleared' })
      return { ok: true, cleared: true, newer: false }
    },
    list: async () => [...this.store.sessions.values()].map((s) => ({ ...s })),
  }

  readonly messages: Pick<HostCalls['messages'], 'load' | 'image' | 'mailRow' | 'toolInput' | 'subagent' | 'subagentTrashed'> = {
    load: async ({ sessionId, limit = 200, beforeSeq, role }) => {
      const all = this.store.messages.get(sessionId) ?? []
      const filtered = all.filter((m) => (!beforeSeq || m.seq < beforeSeq) && (!role || m.role === role))
      return filtered.slice(-limit)
    },
    image: async ({ sessionId, path }) => {
      this.messageImageCalls.push({ sessionId, path })
      const saved = this.savedAttachments.find((a) => a.path === path && a.kind === 'image')
      if (saved) return { ok: true, mime: saved.mime ?? '', data: this.attachmentData.get(path) ?? '', file: path }
      return this.messageImages.get(path) ?? { ok: false, reason: 'not_found', message: `There is no file at ${path}` }
    },
    mailRow: async ({ sessionId, mailId }) => {
      const row = this.store.messages.get(sessionId)?.find((m) => m.kind === 'marker' && JSON.stringify(m.payload).includes(`"messageId":${JSON.stringify(mailId)}`))
      return { seq: row?.seq ?? null }
    },
    toolInput: async ({ sessionId, callId, parentCallId }) => {
      const rows = parentCallId === undefined ? this.store.messages.get(sessionId) : this.store.subagentMessages.get(`${sessionId} ${parentCallId}`)
      const input = rows?.map((m) => m.payload).filter(isRecord).find((p) => p.callId === callId)?.input
      return { input: input === undefined ? null : JSON.stringify(input) }
    },
    subagent: async ({ sessionId, parentCallId, afterSeq = 0, limit = SUBAGENT_STEPS_PAGE }) => {
      this.store.subagentReads += 1
      const key = `${sessionId} ${parentCallId}`
      const all = this.store.subagentMessages.get(key) ?? []
      return all.filter((m) => m.seq > afterSeq && !this.store.subagentTrashedAt.has(`${key} ${m.seq}`)).slice(0, limit)
    },
    subagentTrashed: async ({ sessionId, parentCallId }) => {
      const key = `${sessionId} ${parentCallId}`
      const all = this.store.subagentMessages.get(key) ?? []
      return { steps: all.filter((m) => this.store.subagentTrashedAt.has(`${key} ${m.seq}`)).length }
    },
  }

  private checkWorktree(params: RpcParams<'agents.createSession'>): void {
    const p = this.projectStore.list.find((x) => x.id === params.projectId)
    const refuse = (message: string) => mockError(message)
    if (!p?.git?.isRepo || p.git.denied) {
      throw refuse(p?.git?.denied ? 'Cannot read this git repository — grant folder access and try again' : 'Worktrees need a git repository. This directory is not one.')
    }
    if (!p.trusted) {
      throw refuse(`Project "${p.name}" is not trusted, so checking out a worktree is refused — trust it from the project menu.`)
    }
    const requested = params.worktreeBranch?.trim()
    if (requested && !validBranchName(requested)) throw refuse(`Not a valid branch name: ${requested}`)
  }

  constructor(
    private readonly clock: MockClock,
    private readonly emit: Emit,
    private readonly store: SessionStore,
    private readonly projectStore: ProjectStore,
    private readonly externalSessionsMock: ExternalSessionsMock,
    private readonly trashMock: TrashMock,
    private readonly mailMock: MailMock,
  ) {}
}
