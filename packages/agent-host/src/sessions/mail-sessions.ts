import type { SessionInfo, ToolName } from '@cc/protocol'
import type { BusyAnswer } from '../adapters/contract.js'
import { cardOrTurn, errorMessage } from '@cc/protocol'
import type { MailSessions, ReceiverState } from '../mail/delivery.js'
import type { HandedOverMessage } from '../mail/handoff.js'
import type { LinkedTasks } from '../mail/linked-tasks.js'
import type { MailOps } from '../mail/session-mail.js'
import type { HandOverScope } from '../dev-services/store/mailbox.js'
import type { DelegationHost } from './delegation-flow.js'
import type { DelegationCall, DelegationTarget } from './delegation-host.js'
import type { StopWhy } from './interruptions.js'
import type { SelfCompaction } from './self-compaction.js'
import type { SessionEvents } from './session-events.js'
import type { SessionTools } from './session-tools.js'

/** What the mailbox hears from the manager (#1347): a session gone or stopped, a session that may now take mail, a turn that ended */
export type MailHooks = {
  /** The session went to the archive or was deleted: the replies it owed end (W19) */
  sessionGone(sessionId: string): void
  /** A session's mail address, as this host's mailbox writes it (`addressOf`) */
  address?(sessionId: string): string
  /** A session stopped: the person's Stop, a failure (with its words when known) or a usage limit ends the replies it owed (W19) */
  stopped?(sessionId: string, why: StopWhy, error?: string): void
  /**
   * A handoff moves the original's mail to the successor (mailbox §7.7, `Handoffs.handOver`): all of it for an original that goes, what the
   * children that moved sent it for one that stays (`senders`, session ids). Run inside the transaction of the children's move; it throws to undo both
   */
  handOver?(fromSessionId: string, toSessionId: string, which: HandOverScope, children: readonly string[]): HandedOverMessage[]
  /** What `handOver` would give the successor of an original that goes, read only: the archive preview says it (#1574) */
  handOverPreview?(fromSessionId: string, toSessionId: string): HandedOverMessage[]
  /** The first lines of the mail waiting for the session's reply, which `sessionGone` ends (#1512); `owed` stays empty */
  openWork?(sessionId: string): { unanswered: string[]; owed: string[] }
  /** A session went through `count` compaction cycles in the hour (#2024): the person gets one warning a clock hour */
  compactCycles?(sessionId: string, count: number): void
  /** Mail waits for the session: its turn is coming, and a note of the host's (`sessions` compact's `then`) follows it */
  waiting?(sessionId: string): boolean
  /** Any mail waits for the session: what a tool's sign-in holds (#2445) */
  undelivered?(sessionId: string): boolean
  sessionChanged(sessionId: string): void
  /** Centralu's own word to a session, as a notice in its mail; a `dedupeKey` used already writes nothing */
  notice?(sessionId: string, body: string, dedupeKey: string): void
  /** A turn of the session ended: its rest starts, which the unanswered reminder counts from */
  turnEnded?(sessionId: string): void
  /** The `mail` tool of a session */
  mailbox?(sessionId: string): MailOps | undefined
  /** The id `sessions` read takes for the session a caller's argument names, as mail reads it (`SessionRefs.sessionId`); with `reads`, among those alone */
  session?(sessionId: string, text: string, reads?: (id: string) => boolean): { ok: true; id: string } | { ok: false; error: string }
  /** A session gives a child it started its task: mail from it that needs the child's reply. Returns the mail's id */
  task?(fromSessionId: string, toSessionId: string, text: string): string
  /** The mail `fromSessionId` sent `toSessionId` that waits for its reply is withdrawn, the reader not told; how many */
  withdrawMail?(fromSessionId: string, toSessionId: string): number
  /** The Assistant's role is a new session's (mailbox §7.7, D15): mail sent to the role and not settled goes to it, delivered afresh */
  roleMoved?(toSessionId: string): void
  /** Work given a session on a linked machine, as a task across the link (#1948 step 6) */
  linkedTasks?: LinkedTasks
  /** §7.4: work out of the caller's untrusted project is refused: the whole refusal the tool answers, or null when it may go */
  refusesDelegation?(callerId: string, target: DelegationTarget, call: DelegationCall): string | null
}

/**
 * What the mailbox's view of sessions reaches of the session manager (#1143), typed as the manager declares each member. The manager builds it
 * with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type MailSessionsHost = Pick<DelegationHost, 'adapters' | 'agentRuns' | 'closing' | 'handles' | 'meta' | 'restartPolicy' | 'store' | 'projectTrusted'> & {
  /** What a session's tool says and what goes into its conversation: the mail's delivery and its notes */
  readonly events: SessionEvents
  /** The tools a session receives: its profile, and what it may read */
  readonly tools: SessionTools
  /** A child this host started on a linked machine (`RemoteAgents.of`), with its name and machine as one name */
  linkedChild(sessionId: string): { name: string } | undefined
  /** Whether the session's tool takes a message into the turn it is running, rather than holding it for the next (`midTurnInput`) */
  joinsRunningTurn(sessionId: string): boolean
  /** Whether mail to a session of the tool waits for its sign-in (`ToolSignIns.holds`, #2445) */
  signedOut(tool: ToolName): boolean
  /** A compact Centralu sent and that is not over, during which no mail joins a turn */
  readonly selfCompaction: Pick<SelfCompaction, 'compacts'>
}

/**
 * The mailbox's view of the sessions (#1347): the hooks it hears the manager through, whether a session can take mail now and the delivery
 * into it, and the seat rules its policy reads. What it reaches of the manager is `MailSessionsHost`.
 */
export class MailSessionsView {
  constructor(private readonly host: MailSessionsHost) {}

  /** What the mailbox asks of the sessions (#1347): set once by the host, null in a manager that has no mailbox */
  hooks: MailHooks | null = null

  /** Whether the session's background work is known (`RestartPolicy.backgroundKnown`): what the unanswered reminder's rest rule reads */
  backgroundKnown(sessionId: string): boolean {
    return this.host.restartPolicy.backgroundKnown(sessionId)
  }

  /** A child this host started on a linked machine, by its name there (#2067): mail refuses it as elsewhere, not as gone */
  onLinkedMachine(sessionId: string): { name: string } | undefined {
    return this.host.linkedChild(sessionId)
  }

  /** Tells the mailbox a session stopped (W19). Never throws: a stop is already over, and a notice must not undo it */
  mailStopped(sessionId: string, why: StopWhy, error?: string): void {
    // A host that is leaving writes nothing: its sessions are cut by the leaving, and the next host continues them
    if (this.host.closing) return
    try {
      this.hooks?.stopped?.(sessionId, why, error)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: its stop could not be told to the senders (${errorMessage(e)})`)
    }
  }

  /** A turn of the session ended (`MailHooks.turnEnded`). Never throws: a turn's end must not fail for it */
  mailTurnEnded(sessionId: string): void {
    try {
      this.hooks?.turnEnded?.(sessionId)
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: the end of its turn could not be told to the mailbox (${errorMessage(e)})`)
    }
  }

  /**
   * Centralu's own word to a session as a notice in its mail (`MailHooks.notice`): false when its seat cannot read mail, there is no mailbox, or the
   * write failed, so the caller tells it in its conversation instead. Never throws
   */
  mailNotice(sessionId: string, body: string, dedupeKey: string): boolean {
    const hooks = this.hooks
    if (!hooks?.notice) return false
    try {
      if (!this.canReadMail(sessionId)) return false
      hooks.notice(sessionId, body, dedupeKey)
      return true
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: a notice from Centralu could not be written (${errorMessage(e)})`)
      return false
    }
  }

  useMail(hooks: MailHooks): void {
    this.hooks = hooks
  }

  /** Work given a session on a linked machine, as a task across the link (#1948 step 6); null in a manager that has no mailbox */
  get linkedTasks(): LinkedTasks | null {
    return this.hooks?.linkedTasks ?? null
  }

  /** How the mailbox's delivery reaches a session (#1347): whether it can take mail now, and the mail. See `MailSessions` (mail/delivery.ts) */
  mailSessions(): MailSessions {
    return {
      receiver: (id) => this.mailReceiver(id),
      deliver: (id, input, late) =>
        this.host.events.deliverMail(id, input, { leaving: () => this.host.closing, atRest: () => this.takesAsPlanned(id, input.joins === true), wanted: () => input.wanted?.() ?? true }, late),
      note: (id, text) => {
        if (this.host.meta.has(id)) this.host.events.onEvent({ type: 'notice', sessionId: id, level: 'info', from: 'Centralu', label: 'mail', text })
      },
    }
  }

  /**
   * Whether a notice from Centralu goes into the session's process now without a wake: a live process of a tool that takes quiet input (Claude), in or out
   * of a turn, in a host that is not leaving. For any other the notice waits as mail (`MailPerson.close`)
   */
  tellsMailNow(sessionId: string): boolean {
    const m = this.host.meta.get(sessionId)
    return !!m && !this.host.closing && this.host.handles.has(sessionId) && this.host.adapters.get(m.tool)?.quietInput === true
  }

  /** Puts a notice from Centralu into the session's process, quietly (`tellsMailNow`). It stops nothing: the person's close tells a session its work is not wanted, and the session decides */
  async tellMailNow(sessionId: string, text: string): Promise<void> {
    try {
      await this.host.events.deliverMail(sessionId, { text: `[Centralu] ${text}`, quiet: true, line: 'Centralu told it the person closed its work' })
    } catch (e) {
      console.error(`[mail] could not tell ${sessionId.slice(0, 8)} that the person closed its work (${errorMessage(e)}); the notice goes with its next mail`)
      throw e
    }
  }

  /** Whether a session can be told of mail now, and how (`ReceiverState`, mail/delivery.ts) */
  mailReceiver(id: string): ReceiverState {
    const m = this.host.meta.get(id)
    if (!m) return { kind: 'gone' }
    // A host that is leaving tells nobody anything: the next one delivers
    if (this.host.closing) return { kind: 'busy', why: 'turn' }
    // A card is standing: mail is never taken as its answer. The session's own background work does not hold mail back (`cardOrTurn`)
    const busy = cardOrTurn(m)
    const live = this.host.handles.has(id)
    const quiet = live && this.host.adapters.get(m.tool)?.quietInput === true
    // In a turn its tool takes input into, mail joins that turn, as the person's typing does; not while a compact Centralu sent is not over
    if (busy === 'turn' && live && this.host.joinsRunningTurn(id) && !this.host.selfCompaction.compacts(id)) return { kind: 'ready', live, quiet, auto: m.permissionPreset === 'auto', joins: true }
    if (busy !== null) return { kind: 'busy', why: busy === 'turn' ? 'turn' : 'card' }
    if (m.state === 'limited') return { kind: 'busy', why: 'limited' }
    if (this.host.signedOut(m.tool)) return { kind: 'busy', why: 'signed_out' }
    return { kind: 'ready', live, quiet, auto: m.permissionPreset === 'auto' }
  }

  /** The session can be given a turn of its own now: at rest with no card, limit or signed-out tool standing, in a host that is not leaving (asleep, it is woken) */
  takesTurn(id: string): boolean {
    return this.takesAsPlanned(id, false)
  }

  /**
   * Whether a send from another session reaches it now as a turn it starts: it takes a turn (`takesTurn`), no run another session waits on is going
   * there, and no mail is waiting for it, which goes first. Otherwise the send goes as mail (`mailTask`)
   */
  takesSendNow(id: string): boolean {
    const run = this.host.agentRuns.get(id)
    return this.takesTurn(id) && !(run && !run.finished) && this.hooks?.waiting?.(id) !== true
  }

  /** Work for a session that cannot take it now: mail from the caller that needs its reply, which the delivery gives it once it can */
  mailTask(callerId: string, target: SessionInfo, text: string): Extract<BusyAnswer, { state: 'mailed' }> | { error: string } {
    const hooks = this.hooks
    if (!hooks?.task || !this.canReadMail(target.id)) return { error: `"${target.name}" is busy and takes no mail: send to it once it is at rest.` }
    try {
      return { state: 'mailed', sessionId: target.id, sessionName: target.name, messageId: hooks.task(callerId, target.id, text) }
    } catch (e) {
      return { error: `Could not send it to "${target.name}": ${errorMessage(e)}` }
    }
  }

  /** `MailHooks.withdrawMail`; none without a mailbox */
  withdrawMail(callerId: string, sessionId: string): number {
    return this.hooks?.withdrawMail?.(callerId, sessionId) ?? 0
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

  /** `canReadMail`, as host mail names it */
  hasMail(sessionId: string): boolean {
    return this.canReadMail(sessionId)
  }
}
