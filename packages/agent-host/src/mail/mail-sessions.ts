import type { AgentTools, SessionCore, SessionEvents, StopWhy } from '../sessions/port.js'
import type { SessionInfo } from '@cc/protocol'
import type { BusyAnswer } from '../adapters/contract.js'
import { cardOrTurn, errorMessage } from '@cc/protocol'
import type { MailSessions, ReceiverState } from './delivery.js'
import type { HandedOverMessage } from './handoff.js'
import type { MailPort } from './port.js'
import type { AppAnswers, AppMail } from './mail-reads.js'
import type { AppRef } from '../apps/port.js'
import type { HandOverScope } from '../dev-services/store/mailbox.js'
import type { LinkedMail } from './across-core.js'
import type { SessionContext } from '../sessions/context/port.js'
import { later } from '../kernel/later.js'

/** What the mailbox hears from the manager (#1347): a session gone or stopped, a session that may now take mail, a turn that ended */
export type MailHooks = {
  /** The session went to the archive or was deleted: the replies it owed end (W19); with no heir, the mail it sent that waits for a reply is withdrawn */
  sessionGone(sessionId: string, how: { deleted: boolean; heir: boolean }): void
  /** A session's mail address, as this host's mailbox writes it (`addressOf`) */
  address?(sessionId: string): string
  /** A session stopped: the person's Stop, a failure (with its words when known) or a usage limit ends the replies it owed (W19) */
  stopped?(sessionId: string, why: StopWhy, error?: string, byAddress?: string): void
  /** A turn of the session opened: a stop by the person or a session no longer holds its mail */
  runs?(sessionId: string): void
  /**
   * A handoff moves the original's mail to the successor (mailbox §7.7, `Handoffs.handOver`): all of it for an original that goes, what the
   * children that moved sent it for one that stays (`senders`, session ids). Run inside the transaction of the children's move; it throws to undo both
   */
  handOver?(fromSessionId: string, toSessionId: string, which: HandOverScope, children: readonly string[]): HandedOverMessage[]
  /** What `handOver` would give the successor of an original that goes, read only: the archive preview says it (#1574) */
  handOverPreview?(fromSessionId: string, toSessionId: string): HandedOverMessage[]
  /** The first lines of the mail waiting for the session's reply, which `sessionGone` ends (#1512) */
  openWork?(sessionId: string): string[]
  /** A session went through `count` compaction cycles in the hour (#2024): the person gets one warning a clock hour */
  compactCycles?(sessionId: string, count: number): void
  /** Mail waits for the session: its turn is coming, and a note of the host's (`sessions` compact's `then`) follows it */
  waiting?(sessionId: string): boolean
  sessionChanged(sessionId: string): void
  /** Centralu's own word to a session, stored as a notice in its mail (design §0A, `notice`) */
  notice?(sessionId: string, text: string): void
  /** A turn of the session ended: its rest starts, which the unanswered reminder counts from */
  turnEnded?(sessionId: string): void
  /** The mail port the `mail` tool calls */
  mail?: MailPort
  /** A session gives a child it started its task: mail from it that needs the child's reply. Returns the mail's id */
  task?(fromSessionId: string, toSessionId: string, text: string): string
  /** The Assistant's role is a new session's (mailbox §7.7, D15): mail sent to the role and not settled goes to it, delivered afresh */
  roleMoved?(toSessionId: string): void
  /** Mail to a child on a linked machine (`LinkedMail`) */
  linkedMail?: LinkedMail
} & Partial<AppMail>

/** Why a task did not go to a session as mail, as an agent reads it; the MCP module words it (`MAIL_SESSION_TEXTS`, tools/seat-texts.ts) */
export type MailSessionTexts = {
  takesNoMail(session: string): string
  mailNotSent(session: string, error: string): string
}

/**
 * What the mailbox's view of sessions reaches of the sessions (#1143), typed as the sessions wire declares each member. The sessions wire builds it
 * with getters for its fields (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type MailSessionsHost = Pick<SessionCore, 'adapters' | 'handles' | 'meta'> & { readonly closing: boolean } & {
  readonly mailSessionTexts: MailSessionTexts
  /** What a session's tool says and what goes into its conversation: the mail's delivery and its notes */
  readonly events: SessionEvents
  /** The tools a session receives: its profile, and what it may read */
  readonly tools: Pick<AgentTools, 'roleOf'>
  /** A child this host started on a linked machine (`RemoteAgents.of`), with its name and machine as one name */
  linkedChild(sessionId: string): { name: string } | undefined
  /** Whether the session's tool takes a message into the turn it is running, rather than holding it for the next (`midTurnInput`) */
  joinsRunningTurn(sessionId: string): boolean
  /** A compact Centralu sent and that is not over, during which no mail joins a turn */
  readonly selfCompaction: Pick<SessionContext['selfCompaction'], 'compacts'>
}

/**
 * The mailbox's view of the sessions (#1347): the hooks it hears the manager through, whether a session can take mail now and the delivery
 * into it, and the seat rules its policy reads. What it reaches of the manager is `MailSessionsHost`.
 */
export class MailSessionsView {
  constructor(private readonly host: MailSessionsHost) {}

  /** What the mailbox asks of the sessions (#1347): set once by the mailbox's runtime (mail/host-runtime.ts), unset on a host that has none */
  readonly hooks = later<MailHooks>("the mailbox's hooks")

  /** A child this host started on a linked machine, by its name there (#2067): mail refuses it as elsewhere, not as gone */
  onLinkedMachine(sessionId: string): { name: string } | undefined {
    return this.host.linkedChild(sessionId)
  }

  /** The mail address of the session that stopped another's turn, until that stop is told (`mailStopped`): W19 names it (provisional, owner question Q3) */
  private readonly stoppers = new Map<string, string>()

  /** The session at mail address `by` (here or on a hub that links this computer) stops `sessionId`'s turn now */
  stoppedBy(sessionId: string, by: string): void {
    this.stoppers.set(sessionId, by)
  }

  /** A session's mail address, once mail is wired */
  addressOf(sessionId: string): string | undefined {
    return this.hooks.peek()?.address?.(sessionId)
  }

  /** Tells the mailbox a session stopped (W19). Never throws: a stop is already over, and a notice must not undo it */
  mailStopped(sessionId: string, why: StopWhy, error?: string): void {
    const by = this.stoppers.get(sessionId)
    this.stoppers.delete(sessionId)
    // A host that is leaving writes nothing: its sessions are cut by the leaving, and the next host continues them
    if (this.host.closing) return
    try {
      this.hooks.peek()?.stopped?.(sessionId, why, error, why === 'stopped' ? by : undefined)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: its stop could not be told to the senders (${errorMessage(e)})`)
    }
  }

  /** A turn of the session opened (`MailHooks.runs`): a stop no longer holds its mail. Never throws */
  mailRuns(sessionId: string): void {
    try {
      this.hooks.peek()?.runs?.(sessionId)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: its stop could not be cleared (${errorMessage(e)}); its mail waits for new mail or a turn`)
    }
  }

  /** A turn of the session ended (`MailHooks.turnEnded`). Never throws: a turn's end must not fail for it */
  mailTurnEnded(sessionId: string): void {
    try {
      this.hooks.peek()?.turnEnded?.(sessionId)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: the end of its turn could not be told to the mailbox (${errorMessage(e)})`)
    }
  }

  /** Centralu's own word to a session (design §0A): stored as a notice in its mail, which delivers it as any mail. Never throws */
  notice(sessionId: string, text: string): void {
    try {
      this.hooks.peek()?.notice?.(sessionId, text)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: a notice from Centralu could not be written (${errorMessage(e)})`)
    }
  }

  /** The session changed (`MailHooks.sessionChanged`): its mail looks again. Never throws */
  mailPoke(sessionId: string): void {
    try {
      this.hooks.peek()?.sessionChanged(sessionId)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: ${errorMessage(e)}`)
    }
  }

  /** The work the session holds open (`MailHooks.openWork`); null when it could not be read */
  mailWork(sessionId: string): string[] | null {
    try {
      return this.hooks.peek()?.openWork?.(sessionId) ?? []
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: its open work could not be read (${errorMessage(e)})`)
      return null
    }
  }

  /** What a handoff from `from` to `to` would move (`MailHooks.handOverPreview`); null when it could not be read */
  mailHandOverPreview(from: string, to: string): HandedOverMessage[] | null {
    try {
      return this.hooks.peek()?.handOverPreview?.(from, to) ?? []
    } catch (e) {
      console.error(`[mail] ${from.slice(0, 8)}: what a handoff would move could not be read (${errorMessage(e)})`)
      return null
    }
  }

  /** The session left (`MailHooks.sessionGone`). Never throws */
  mailGone(sessionId: string, how: { deleted: boolean; heir: boolean }): void {
    try {
      this.hooks.peek()?.sessionGone(sessionId, how)
    } catch (e) {
      // The trash move has happened and is not undone by the mailbox: the delivery sweep moves the work on at its next run
      console.error(`[mail] ${sessionId.slice(0, 8)}: the work it held could not be moved on (${errorMessage(e)}); the next sweep does it`)
    }
  }

  /** Mail from an app to a session (`MailHooks.appMail`); throws when this manager has no mailbox, or the mailbox's refusal */
  appMail(app: AppRef, toSessionId: string, mail: { text: string; needsReply: boolean; choices?: readonly string[] }): string {
    const hooks = this.hooks.peek()
    if (!hooks?.appMail) throw new Error('this Centralu has no mail')
    return hooks.appMail(app, toSessionId, mail)
  }

  /** What an app reads of mail it sent (`MailHooks.appAnswers`); null in a manager that has no mailbox */
  appAnswers(app: AppRef, mailId: string): AppAnswers | null {
    return this.hooks.peek()?.appAnswers?.(app, mailId) ?? null
  }

  /** Mail to a child on a linked machine (`LinkedMail`); null in a manager that has no mailbox */
  get linkedMail(): LinkedMail | null {
    return this.hooks.peek()?.linkedMail ?? null
  }

  /** How the mailbox's delivery reaches a session (#1347): whether it can take mail now, and the mail. See `MailSessions` (mail/delivery.ts) */
  mailSessions(): MailSessions {
    return {
      receiver: (id) => this.mailReceiver(id),
      deliver: (id, input, late) =>
        this.host.events.deliverMail(id, input, { leaving: () => this.host.closing, atRest: () => this.takesAsPlanned(id, input.joins === true) }, late),
      note: (id, text) => {
        if (this.host.meta.has(id)) this.host.events.onEvent({ type: 'notice', sessionId: id, level: 'info', from: 'Centralu', label: 'mail', text })
      },
    }
  }

  /** Whether a session can be told of mail now, and how (`ReceiverState`, mail/delivery.ts) */
  mailReceiver(id: string): ReceiverState {
    const m = this.host.meta.get(id)
    if (!m) return { kind: 'gone' }
    // A host that is leaving tells nobody anything: the next one delivers
    if (this.host.closing) return { kind: 'busy', why: 'turn' }
    const live = this.host.handles.has(id)
    const quiet = live && this.host.adapters.get(m.tool)?.quietInput === true
    /*
     * Mail goes in as the person's typing does (design §5.3): into a turn its tool takes input into, after the turn for one that does not,
     * and not while a compact Centralu sent is not over. A card, a usage limit or a signed-out tool holds back no typing, so no mail either:
     * a delivery the tool refuses is tried again at the next sweep
     */
    if (cardOrTurn(m) !== null) {
      if (live && this.host.joinsRunningTurn(id) && !this.host.selfCompaction.compacts(id)) return { kind: 'ready', live, quiet, joins: true }
      return { kind: 'busy', why: 'turn' }
    }
    return { kind: 'ready', live, quiet }
  }

  /** The session can be given a turn of its own now: at rest with no card, limit or signed-out tool standing, in a host that is not leaving (asleep, it is woken) */
  takesTurn(id: string): boolean {
    return this.takesAsPlanned(id, false)
  }

  /**
   * Whether a send from another session reaches it now as a turn it starts: it takes a turn (`takesTurn`), and no mail is waiting for it, which
   * goes first. Otherwise the send goes as mail (`mailTask`)
   */
  takesSendNow(id: string): boolean {
    return this.takesTurn(id) && this.hooks.peek()?.waiting?.(id) !== true
  }

  /** Work for a session that cannot take it now: mail from the caller that needs its reply, which the delivery gives it once it can */
  mailTask(callerId: string, target: SessionInfo, text: string): Extract<BusyAnswer, { state: 'mailed' }> | { error: string } {
    const hooks = this.hooks.peek()
    if (!hooks?.task || !this.canReadMail(target.id)) return { error: this.host.mailSessionTexts.takesNoMail(target.name) }
    try {
      return { state: 'mailed', sessionId: target.id, sessionName: target.name, messageId: hooks.task(callerId, target.id, text) }
    } catch (e) {
      return { error: this.host.mailSessionTexts.mailNotSent(target.name, errorMessage(e)) }
    }
  }


  /** The session still takes mail as the delivery planned it: woken at rest, or joining its turn. Otherwise the mail waits (`MailNotAtRest`) and is planned again */
  private takesAsPlanned(id: string, joins: boolean): boolean {
    const r = this.mailReceiver(id)
    return r.kind === 'ready' && (r.joins === true) === joins
  }

  /**
   * Whether the session has the mail tool: every session here does (the role table gives it to every role). This is the receive rule (who may be
   * written to, and who is woken by mail), and it does not look at the process: a process the keeper handed over after a swap is still the session's
   */
  canReadMail(sessionId: string): boolean {
    return this.host.tools.roleOf(sessionId) !== null
  }

}
