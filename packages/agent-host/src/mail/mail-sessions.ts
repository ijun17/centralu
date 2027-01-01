import type { AgentTools, SessionCore, SessionEvents, StopWhy, TurnContinue } from '../sessions/port.js'
import type { SessionInfo } from '@cc/protocol'
import type { RefusedBy } from '../tool-sign-ins.js'
import { cardOrTurn, errorMessage, isInTurn } from '@cc/protocol'
import type { MailSessions, ReceiverState } from './delivery.js'
import { sentLine, type NotedLine } from './frame.js'
import type { HandedOverMessage } from './handoff.js'
import type { MailPort } from './port.js'
import type { AppAnswers, AppMail } from './mail-reads.js'
import type { MiniappRef } from '../miniapps/port.js'
import type { HandOverScope } from '../dev-services/store/mailbox.js'
import type { LinkedMail } from './across-core.js'
import type { SessionContext } from '../sessions/context/port.js'
import { later } from '../kernel/later.js'

type Mailed = { state: 'mailed'; sessionId: string; sessionName: string; messageId: string; note?: true }

export type StopPress = { by?: string | undefined; at: number }

export type MovedSchedule = { id: string; text: string }
export type LostWith = { questions: string[]; schedules: string[] }

export type MailHooks = {
  sessionGone(sessionId: string, how: { deleted: boolean; heir: boolean }): void
  address?(sessionId: string): string
  ownIds?(): readonly string[]
  hubs?(): readonly { label: string; name: string }[]
  stopped?(sessionId: string, why: StopWhy, error?: string, byAddress?: string, at?: number): void
  runs?(sessionId: string): void
  handOver?(fromSessionId: string, toSessionId: string, which: HandOverScope, children: readonly string[]): HandedOverMessage[]
  handOverPreview?(fromSessionId: string, toSessionId: string): HandedOverMessage[]
  openWork?(sessionId: string): string[]
  lostWith?(sessionId: string): LostWith
  schedulesMove?(fromSessionId: string, toSessionId: string): MovedSchedule[]
  projectGone?(projectId: string): void
  compactCycles?(sessionId: string, count: number): void
  signInLost?(tool: string, words: { label: string; step: string; by: RefusedBy }, since: number): void
  tellAssistant?(text: string, dedupeKey: string): void
  waiting?(sessionId: string): boolean
  asksPerson?(): ReadonlySet<string>
  sessionChanged(sessionId: string): void
  notice?(sessionId: string, text: string, dedupeKey?: string): void
  opening?(sessionId: string, body: string): void
  turnEnded?(sessionId: string): void
  mail?: MailPort
  task?(fromSessionId: string, toSessionId: string, text: string): string
  roleMoved?(toSessionId: string): void
  linkedMail?: LinkedMail
} & Partial<AppMail>

export type MailSessionTexts = {
  takesNoMail(session: string): string
  mailNotSent(session: string, error: string): string
}

export type MailSessionsHost = Pick<SessionCore, 'adapters' | 'handles' | 'meta'> & { readonly closing: boolean } & {
  readonly mailSessionTexts: MailSessionTexts
  readonly events: SessionEvents
  readonly tools: Pick<AgentTools, 'roleOf'>
  linkedChild(sessionId: string): { name: string } | undefined
  readonly selfCompaction: Pick<SessionContext['selfCompaction'], 'compacts'>
  readonly turnContinue: Pick<TurnContinue, 'stands'>
}

export class MailSessionsView {
  constructor(private readonly host: MailSessionsHost) {}

  readonly hooks = later<MailHooks>("the mailbox's hooks")

  onLinkedMachine(sessionId: string): { name: string } | undefined {
    return this.host.linkedChild(sessionId)
  }

  private readonly presses = new Map<string, StopPress>()

  stopPressed(sessionId: string, by?: string): void {
    const underWay = this.presses.has(sessionId) && this.host.handles.get(sessionId)?.stopping?.() !== false
    if (!underWay) this.presses.set(sessionId, { by, at: Date.now() })
  }

  pressOfEndedTurn(sessionId: string): StopPress | undefined {
    const press = this.presses.get(sessionId)
    this.presses.delete(sessionId)
    return press
  }

  asksPerson(): ReadonlySet<string> {
    return this.hooks.peek()?.asksPerson?.() ?? new Set()
  }

  addressOf(sessionId: string): string | undefined {
    return this.hooks.peek()?.address?.(sessionId)
  }

  ownIds(): readonly string[] {
    return this.hooks.peek()?.ownIds?.() ?? []
  }

  hubs(): readonly { label: string; name: string }[] {
    return this.hooks.peek()?.hubs?.() ?? []
  }

  mailStopped(sessionId: string, why: StopWhy, error?: string, press?: StopPress): void {
    if (this.host.closing) return
    try {
      this.hooks.peek()?.stopped?.(sessionId, why, error, why === 'stopped' ? press?.by : undefined, press?.at)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: its stop could not be told to the senders (${errorMessage(e)})`)
    }
  }

  mailRuns(sessionId: string): void {
    try {
      this.hooks.peek()?.runs?.(sessionId)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: its stop could not be cleared (${errorMessage(e)}); its mail waits for new mail or a turn`)
    }
  }

  mailTurnEnded(sessionId: string): void {
    try {
      this.hooks.peek()?.turnEnded?.(sessionId)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: the end of its turn could not be told to the mailbox (${errorMessage(e)})`)
    }
  }

  notice(sessionId: string, text: string, dedupeKey?: string): boolean {
    const hooks = this.hooks.peek()
    if (!hooks?.notice) return false
    try {
      hooks.notice(sessionId, text, dedupeKey)
      return true
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: a notice from Centralu could not be written (${errorMessage(e)})`)
      return false
    }
  }

  opening(sessionId: string, body: string): void {
    const hooks = this.hooks.get()
    if (!hooks.opening) throw new Error('this Centralu has no mail')
    hooks.opening(sessionId, body)
  }

  mailPoke(sessionId: string): void {
    try {
      this.hooks.peek()?.sessionChanged(sessionId)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: ${errorMessage(e)}`)
    }
  }

  mailWork(sessionId: string): string[] | null {
    try {
      return this.hooks.peek()?.openWork?.(sessionId) ?? []
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: its open work could not be read (${errorMessage(e)})`)
      return null
    }
  }

  lostWith(sessionId: string): LostWith {
    return this.hooks.peek()?.lostWith?.(sessionId) ?? { questions: [], schedules: [] }
  }

  mailHandOverPreview(from: string, to: string): HandedOverMessage[] | null {
    try {
      return this.hooks.peek()?.handOverPreview?.(from, to) ?? []
    } catch (e) {
      console.error(`[mail] ${from.slice(0, 8)}: what a handoff would move could not be read (${errorMessage(e)})`)
      return null
    }
  }

  mailGone(sessionId: string, how: { deleted: boolean; heir: boolean }): void {
    try {
      this.hooks.peek()?.sessionGone(sessionId, how)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: the work it held could not be moved on (${errorMessage(e)}); the next sweep does it`)
    }
  }

  appMail(app: MiniappRef, toSessionId: string, mail: { text: string; needsReply: boolean; choices?: readonly string[] }): string {
    const hooks = this.hooks.peek()
    if (!hooks?.appMail) throw new Error('this Centralu has no mail')
    return hooks.appMail(app, toSessionId, mail)
  }

  appAnswers(app: MiniappRef, mailId: string): AppAnswers | null {
    return this.hooks.peek()?.appAnswers?.(app, mailId) ?? null
  }

  get linkedMail(): LinkedMail | null {
    return this.hooks.peek()?.linkedMail ?? null
  }

  mailSessions(): MailSessions {
    return {
      receiver: (id) => this.mailReceiver(id),
      deliver: (id, input, late) =>
        this.host.events.deliverMail(id, input, { leaving: () => this.host.closing, atRest: input.stillGoes ?? (() => this.takesTurn(id)) }, late),
      note: (id, line) => this.note(id, line),
    }
  }

  private note(id: string, line: NotedLine): void {
    if (this.host.meta.has(id)) this.host.events.onEvent({ type: 'notice', sessionId: id, level: 'info', from: 'Centralu', label: 'mail', ...line })
  }

  mailReceiver(id: string): ReceiverState {
    const m = this.host.meta.get(id)
    if (!m) return { kind: 'gone' }
    if (this.host.closing) return { kind: 'busy', why: 'turn' }
    const handle = this.host.handles.get(id)
    const live = handle !== undefined
    const adapter = this.host.adapters.get(m.tool)
    const quiet = live && adapter?.quietInput === true
    if (cardOrTurn(m) !== null) {
      if (live && !handle.stopping?.() && !this.host.selfCompaction.compacts(id)) return { kind: 'ready', live, quiet, joins: isInTurn(m.state) && !this.host.turnContinue.stands(id) ? 'turn' : 'wait' }
      return { kind: 'busy', why: 'turn' }
    }
    return { kind: 'ready', live, quiet }
  }

  takesTurn(id: string): boolean {
    const r = this.mailReceiver(id)
    return r.kind === 'ready' && !r.joins
  }

  mailTask(callerId: string, target: SessionInfo, text: string): Mailed | { error: string } {
    const hooks = this.hooks.peek()
    if (!hooks?.task || !this.canReadMail(target.id)) return { error: this.host.mailSessionTexts.takesNoMail(target.name) }
    try {
      const messageId = hooks.task(callerId, target.id, text)
      this.note(callerId, sentLine(messageId))
      return { state: 'mailed', sessionId: target.id, sessionName: target.name, messageId }
    } catch (e) {
      return { error: this.host.mailSessionTexts.mailNotSent(target.name, errorMessage(e)) }
    }
  }

  canReadMail(sessionId: string): boolean {
    return this.host.tools.roleOf(sessionId) !== null
  }

}
