import type { BackgroundTask, NormalizedEvent, SessionInfo } from '@cc/protocol'
import {
  // The frame's single-line field (#120) — lives in protocol (app-frames.ts) because the mock
  // also needs to put words into a session built with the same frame.
  frameField,
  workTasks,
} from '@cc/protocol'
import { inTurn } from '../idle.js'
import { agentLook, errorMessage, SHUTDOWN_WORDS } from '@cc/protocol'
import { errorKind } from './error-kind.js'
import { wentWithItsProcess } from './interruptions.js'
import { ANSWER_KEPT_CHARS, PERSON_TURN_ENDED, PREVIEW_CHARS, TURN_ENDED, answerKept, clipped, lastResponseLine } from '../mail/last-response.js'
import type { AnswerKept, LastResponse } from '../mail/last-response.js'
import type { StopWhy } from '../mail/stop-notices.js'
import { asObj, str } from '../json-value.js'
import { OWN_WORK_SETTLE_MS } from './child-ownership.js'
import type { DelegationHost } from './delegation-flow.js'
import type { ProjectRegistry } from './project-registry.js'
import { labelOf, previewOf } from './transcript-view.js'
import { lastResponse, lastResponseSeq } from './turn-answer.js'
import { cleanUpLine } from './tool-answers.js'
import { namedCall } from './tool-seats.js'
import type { RoutedCardsHost } from './routed-cards.js'
import { agentState, cleanUpDue, ownAgents } from './own-agents.js'
import { GONE_PROJECT } from '../dev-services/store/projects.js'

/** The sender Centralu's own words to a session are recorded under in its conversation (#673): like `HUB_SENDER`, no session's id */
const HOST_SENDER = '_centralu'

/** The person's part in a turn a report tells of (#1377), and what Centralu did to it: an update cut it (#1966) */
export type ReportPart = { wrote?: true; cut?: true }

/** A turn an update cut and Centralu continued (#1966): whoever it answers heard nothing of the cut, so its end says so */
const CUT_CONTINUED = 'An update of Centralu cut this turn and Centralu continued it.\n'

/** What a report says of the person's part in the turn it reports (#1377): Centralu's own words, never the person's */
function personPartLine(turn: ReportPart | undefined): string {
  // An update cut the turn and Centralu continued it (#1966): its parent heard nothing of the cut, so the end says so
  const centralu = turn?.cut ? CUT_CONTINUED : ''
  if (turn?.wrote) return `${centralu}The person wrote in this session during this turn.\n`
  return centralu
}
/**
 * What a child's reports reach of the session manager (#428), typed as the manager declares each member. The manager
 * builds it with getters for its fields (`SessionManager.parts`), so each is read when used, never kept.
 */
export type ChildReportsHost = Pick<DelegationHost, 'children' | 'deliver' | 'disposing' | 'meta' | 'selfCompaction' | 'store' | 'trashing'> &
  Pick<RoutedCardsHost, 'toolProfileOf'> & {
    /** A session at rest answers its open tasks with its last response (`MailSessionsView.mailLastResponse`) */
    mailLastResponse(sessionId: string, last: SessionLastResponse): void
    /** A watch waits for the session's rest (`MailSessionsView.mailWatchedAtRest`): its settle tells it as it answers tasks */
    mailWatchedAtRest(sessionId: string): boolean
    /** Centralu's own word as a notice in the session's mail (`MailSessionsView.mailNotice`): false when its seat cannot read mail */
    mailNotice(sessionId: string, body: string, dedupeKey: string): boolean
  } &
  Pick<ProjectRegistry, 'projectRow'>

/**
 * A last response as the session side words it (`MailHooks.lastResponse`): Centralu's words for a session that gave the work, by its id, or for the person
 * (null). `relay`: the same answer told in the conversation of a session whose seat cannot read mail, as the relayed report it always had (`deliverReport`);
 * `told` once it went in
 */
export type SessionLastResponse = Omit<LastResponse, 'body' | 'answers'> & { body: (receiverId: string | null) => string; relay: (receiverId: string, told: () => void) => void }

/**
 * What a session's turn's end tells the sessions and the person that gave it work (#166, #698, #721, docs/plans/mailbox.md §10.6.3): its last response
 * answers the tasks it did not reply to once it is at rest, or settled after its own background work ended; the report of a linked machine's child,
 * and the one guarded way of telling a session anything. Moved out of the session manager as it was (#428); what it reaches of the
 * manager is `ChildReportsHost`.
 */
export class ChildReports {
  constructor(private readonly host: ChildReportsHost) {}

  /** The settle timer of a session whose own background work ended with no turn running (`settleAtRest`) */
  private readonly settles = new Map<string, ReturnType<typeof setTimeout>>()
  /** Sessions whose tool ended a turn of its own while an input waits to run (#2318), until that input's turn begins, it is lost, or the settle answers */
  private readonly inputWaits = new Set<string>()
  /** Sessions whose turn an update cut and Centralu continued (#1966), ended when they were not at rest: the answer that follows says so. Memory only */
  private readonly cutsUntold = new Set<string>()

  /**
   * A turn ended as a turn does (not a stop, not Centralu's compaction or continue): a session at rest answers each task it did not reply to with its
   * last response (§10.6.3), but mail the tool holds queued for a turn after, which that turn answers. One whose own background work runs is not at
   * rest: that work's end does it (`settleAtRest`). `cut`: an update cut the turn and Centralu continued it (#1966), said by the answer that follows,
   * this one or a later one. Never throws
   */
  turnEndedAtRest(sessionId: string, cut = false): void {
    if (cut) this.cutsUntold.add(sessionId)
    this.answerAtRest(sessionId, true)
  }

  /** An update cut the turn and Centralu continued it (#1966), and the turn's end is a later one's (#2318): the answer that follows says so */
  noteCut(sessionId: string): void {
    this.cutsUntold.add(sessionId)
  }

  /** A turn stopped: its stop notice releases what the session owed, so a cut kept from a turn before is no later answer's to tell (#1966) */
  turnStopped(sessionId: string): void {
    this.cutsUntold.delete(sessionId)
  }

  /**
   * `stoppedId`'s stop, told to a session whose seat cannot read mail (`StopNoticeOptions.relayToMailless`, mailbox.md §10.6.3): the
   * relayed report in the words for that ending (`deliverReport`): failed with the kind of its error, the usage limit, else how its interruption says it
   * stopped. `told` once it went in. Never throws
   */
  relayStop(receiverId: string, stoppedId: string, why: StopWhy, told: () => void): void {
    const m = this.host.meta.get(stoppedId)
    if (!m) return
    try {
      const { name, project } = this.reportedAs(m)
      const { preview, seq } = this.turnWords(stoppedId)
      const error = why === 'error' ? this.host.store.messages.loadMessages(stoppedId, 50).findLast((r) => r.role === 'system' && asObj(r.payload).type === 'error') : undefined
      const ending = why === 'error' ? { type: 'error' as const, error: { message: str(asObj(asObj(error?.payload).error).message) } } : { type: why === 'limit' ? ('limit_reached' as const) : ('state_change' as const) }
      void this.deliverReport(receiverId, stoppedId, name, project, preview, ending, seq, undefined, told)
    } catch (e) {
      console.error(`[mail] ${stoppedId.slice(0, 8)}: its stop could not be told to ${receiverId.slice(0, 8)} (${errorMessage(e)})`)
    }
  }

  /**
   * The session's own background work changed, or this host started: once that work is over and no turn runs, the turn its end may start (Claude starts
   * one within a second) answers; if none starts within `OWN_WORK_SETTLE_MS`, its last response answers the tasks no stop released (#721), the
   * person's own work's too, and a watch on it hears its turn ended (docs/plans/mailbox.md §18.3). Only for a session with something to answer or tell
   */
  settleAtRest(sessionId: string): void {
    this.stopSettling(sessionId)
    const m = this.host.meta.get(sessionId)
    if (this.host.disposing || !m || inTurn(m.state) || this.ownTasksRunning(sessionId).length > 0) return
    if (this.host.children.openTasks(sessionId, 'to').length === 0 && !this.host.mailWatchedAtRest(sessionId)) return
    const timer = setTimeout(() => {
      this.settles.delete(sessionId)
      const now = this.host.meta.get(sessionId)
      if (this.host.disposing || !now || inTurn(now.state) || this.ownTasksRunning(sessionId).length > 0) return
      // It answers now: a later end of its process is no stop of work it owes
      this.inputWaits.delete(sessionId)
      this.answerAtRest(sessionId, false)
    }, OWN_WORK_SETTLE_MS)
    timer.unref?.()
    this.settles.set(sessionId, timer)
  }

  /**
   * A question the session asked a giver was settled with no answer that goes to it (marked handled): the report its question held for that giver is
   * owed now (#2348), and its last response gives it if it is at rest; otherwise its turn's end or settle does. Tasks a stop released are not
   * answered by it, as at a settle. Never throws
   */
  questionSettled(sessionId: string): void {
    this.answerAtRest(sessionId, false)
  }

  /** The tool ended a turn of its own while an input waits to run (#2318): if that input's turn never begins, the session settles at rest and answers */
  inputWaiting(sessionId: string): void {
    this.inputWaits.add(sessionId)
    this.settleAtRest(sessionId)
  }

  /** The waiting input's turn began, it was lost, or the session went: whether one waited (`inputWaiting`) */
  inputEnded(sessionId: string): boolean {
    return this.inputWaits.delete(sessionId)
  }

  /** Ends a settle timer; with no session, every one (the host is leaving) */
  stopSettling(sessionId?: string): void {
    for (const [id, timer] of [...this.settles]) {
      if (sessionId !== undefined && id !== sessionId) continue
      clearTimeout(timer)
      this.settles.delete(id)
    }
  }

  /**
   * The session's last response answers its open tasks, when it is at rest (`agentLook`: finished): the words of its last turn, which ran them (a
   * call's run reads every turn since it began, so it is not the answer), else its last response before it
   */
  private answerAtRest(sessionId: string, released: boolean): void {
    const m = this.host.meta.get(sessionId)
    // A turn that asked to compact with a next step is not the work's end: the step's turn goes on with it (#2164)
    if (this.host.disposing || !m || agentLook(m) !== 'finished' || this.host.selfCompaction.goesOn(sessionId)) return
    try {
      const { words, preview, seq } = this.turnWords(sessionId)
      const writtenAt = seq === undefined ? undefined : this.host.store.messages.loadMessages(sessionId, 200).find((r) => r.seq === seq)?.ts
      const cut = this.cutsUntold.delete(sessionId)
      this.host.mailLastResponse(sessionId, {
        body: (receiverId) => this.lastResponseWords(receiverId, sessionId, answerKept(words, ANSWER_KEPT_CHARS), seq, cut),
        relay: (receiverId, told) => {
          const { name, project } = this.reportedAs(m)
          void this.deliverReport(receiverId, sessionId, name, project, preview, { type: 'turn_complete' }, seq, cut ? { cut: true } : undefined, told)
        },
        ...(words ? { answer: words } : {}),
        ...(writtenAt !== undefined ? { writtenAt } : {}),
        released,
      })
    } catch (e) {
      console.error(`[mail] ${sessionId.slice(0, 8)}: its last response could not answer its tasks (${errorMessage(e)})`)
    }
  }

  /**
   * Centralu's words beside a last response, for the session that gave the work, in its form of the calls named. The person (`null`) reads one line, and
   * the cut's when there was one: the window shows the last response itself
   */
  private lastResponseWords(receiverId: string | null, childId: string, answered: AnswerKept, seq: number | undefined, cut: boolean): string {
    if (receiverId === null) return cut ? `${PERSON_TURN_ENDED}\n${CUT_CONTINUED.trimEnd()}` : PERSON_TURN_ENDED
    const read = `read_session(sessionId="${childId}"${seq !== undefined ? `, around=${seq}` : ''})`
    return (
      `${TURN_ENDED}\nid: ${childId}\n${cut ? CUT_CONTINUED : ''}\n` +
      lastResponseLine(read, answered) +
      this.cleanUpWords(receiverId, childId)
    )
  }

  /** The background work the session's tool lists as running, which a turn ending now does not end (#721). A timer the tool holds (`/loop`, a scheduled prompt) is not work: a report is not held for it, or a loop would hold it for good */
  ownTasksRunning(sessionId: string): BackgroundTask[] {
    const m = this.host.meta.get(sessionId)
    return m ? workTasks(m.backgroundTasks) : []
  }
  /** Where the session's last response starts, as its preview reads it (#1186): the report names the read that shows it */
  private answerSeq(sessionId: string): number | undefined {
    return lastResponseSeq(this.host.store.messages.loadMessages(sessionId, 50)) ?? undefined
  }

  /**
   * How a report names the session it is about, and its project: as read_session lists it (`labelOf`), so a resumed
   * conversation is not named by its compaction summary's first line
   */
  reportedAs(m: SessionInfo): { name: string; project: string } {
    const project = m.projectId ? (this.host.projectRow(m.projectId)?.name ?? GONE_PROJECT) : '(none)'
    return { name: labelOf(this.host.store.messages, m), project }
  }

  /** A session as Centralu's word names it to another (`reportedAs`), or its id once it is gone */
  nameOf(sessionId: string): string {
    const m = this.host.meta.get(sessionId)
    return m ? this.reportedAs(m).name : sessionId
  }

  /**
   * The words of the session's latest turn: those it said so far, or none, never the turn before's (#1604, #1946). A stop notice quotes them for the turn
   * a stop cut, and the report relayed to a seat without mail, as a `preview`; a last response is them (§10.6.3), kept whole as a report's answer up
   * to `ANSWER_KEPT_CHARS` (#2358 item 3). A turn not seen to begin (one an older build ran) reads as the session's preview does
   */
  turnWords(sessionId: string): { words: string; preview: string; seq: number | undefined } {
    const span = this.host.children.latestTurnRows(sessionId)
    const rows = span ? this.host.store.messages.loadMessages(sessionId, 200) : undefined
    const full = rows && span ? lastResponse(rows, span) : previewOf(this.host.store.messages, sessionId, ANSWER_KEPT_CHARS)
    const seq = rows && span ? (lastResponseSeq(rows, span) ?? undefined) : this.answerSeq(sessionId)
    return { words: clipped(full, ANSWER_KEPT_CHARS), preview: clipped(full, PREVIEW_CHARS), seq }
  }

  /**
   * Reports the end of a turn as one relayed message in the session told (#166): the last response that answers a task of a session whose seat cannot
   * read mail (`SessionLastResponse.relay`, mailbox.md §10.6.3), and its stop
   */
  async deliverReport(
    assistantId: string,
    sessionId: string,
    name: string,
    project: string,
    preview: string,
    ending: Pick<NormalizedEvent, 'type'> & { error?: { message?: string } },
    /** Where its last response starts in its conversation, when it is read here: the read the model is pointed to (#1186) */
    answerSeq?: number,
    /** The person's part in the turn reported (#1377): they wrote into it; and an update's part in it (#1966) */
    part?: ReportPart,
    /** Told once the report went in, now or from the held notices (`tellSession`) */
    told?: () => void,
  ): Promise<boolean> {
    /*
     * How it ended is stated on the first line (#166) — writing a failed run as "it finished" makes
     * both the person and the Assistant read it as a success. On failure, the error message is
     * included too. The error is not the agent's last response, so it never shows up in the preview.
     */
    /*
     * A turn cut short by the network or by its tool is not a failure of the work (#698): it continues where it stopped
     * once it is sent a message, and nothing else will continue it. Said first, so the caller does not redo the work.
     */
    const stop = this.host.meta.get(sessionId)?.interruption
    const cutShort = stop?.reason === 'network' || stop?.reason === 'interrupted' || wentWithItsProcess(stop)
    const outcome =
      (stop?.reason === 'network' ? `[Centralu] The assigned work stopped before finishing: a network error ended its turn.\n`
      : stop?.reason === 'interrupted' ? `[Centralu] The assigned work stopped before finishing: its tool interrupted the turn.\n`
      : stop?.reason === 'quit' ? `[Centralu] The assigned work stopped before finishing: Centralu quit or restarted during its turn.\n`
      : stop?.reason === 'shutdown' ? `[Centralu] The assigned work stopped before finishing: ${SHUTDOWN_WORDS} during its turn.\n`
      : ending.type === 'error' ? `[Centralu] The assigned work failed.\n`
      : ending.type === 'limit_reached' ? `[Centralu] The assigned work stopped after hitting a usage limit.\n`
      : ending.type === 'turn_complete' ? `${TURN_ENDED}\n`
      : `[Centralu] The assigned work stopped before finishing.\n`) + personPartLine(part)
    const message = stop?.detail ?? (ending.type === 'error' ? String(ending.error?.message ?? '') : '')
    const failure = message ? `Error: ${message.slice(0, 600)}\n\n` : ''
    const resume = cutShort
      ? `It keeps its conversation: send it a message to go on${stop?.reason === 'network' ? ', once the network is back' : ''}, the same one the person's Continue sends: "Continue where you stopped. Check what already happened before repeating a step."\n`
      : ''
    const cleanUp = !stop && ending.type === 'turn_complete' ? this.cleanUpWords(assistantId, sessionId) : ''
    const read = `read_session(sessionId="${sessionId}"${answerSeq !== undefined ? `, around=${answerSeq}` : ''})`
    const kind = message ? (stop?.reason === 'network' ? 'network' : errorKind(message)) : undefined
    /*
     * What the model reads (#1186): how the work ended, the session's id, the kind of its tool's error, how to go on, and the read that shows
     * its last response and that error. Nothing the reported session, its tool, its machine or a name could have written goes in (#120): not
     * its last response, its error's words, its name, its project's or its tasks' descriptions; read_session lists the names by id.
     * Without them a failed run, a usage limit and the way to continue would reach the store and the screen and never the model. The thread's
     * report is these words too: the mailbox shows it under Centralu's name
     */
    const forModel =
      outcome +
      `id: ${sessionId}\n\n` +
      (kind ? `Its tool's error, by kind: ${kind}. Its words are its tool's, not Centralu's, so they are not repeated here: ${read} shows them.\n\n` : '') +
      resume +
      `Its last response is that session's own words, so it is not repeated here: ${read} reads it${preview ? '' : ' (it had none)'}.` +
      cleanUp
    const stored =
      outcome +
      `Session: ${frameField(name)}\n` +
      `id: ${sessionId}\n` +
      `Project: ${frameField(project)}\n\n` +
      failure +
      resume +
      `Last response:\n${preview || '(no content)'}\n\n` +
      `If you need more, you can read that session's recent conversation with read_session.` +
      cleanUp
    // A seat without the mail tool reads no mail: the relayed message is how it is told
    return this.tellSession(
      assistantId,
      stored,
      // A report is not the person's own words either (FR-11) — the reporting session is tagged as its
      // source
      { sessionId, name },
      true,
      forModel,
      told,
    )
  }

  /**
   * A finished child's report to the session that started it (#690): the line that names deleting it once its answer is
   * used, and how many of its other children have finished too. Asked why fourteen finished children were left, a parent
   * said it had forgotten the last step. Only for its own start_agent child: a report on another session (a
   * send_to_session, an ask_project) is of a session it does not delete.
   */
  private cleanUpWords(parentId: string, childId: string): string {
    const child = this.host.meta.get(childId)
    if (!child || !cleanUpDue(child, parentId)) return ''
    // Counted as agent_session list counts them (own-agents.ts), so the number matches what list shows
    const others = ownAgents(this.host, parentId).filter((s) => s.id !== childId && agentState(this.host, s) === 'finished').length
    return (
      `\n${cleanUpLine(childId, this.agentCall(parentId, { sessionId: childId, action: 'delete' }))}` +
      (others ? `\n${others} other session${others === 1 ? '' : 's'} you started ${others === 1 ? 'has' : 'have'} ended ${others === 1 ? 'its turn' : 'their turns'} and remain${others === 1 ? 's' : ''}: ${this.agentCall(parentId, { action: 'list' })} shows them.` : '')
    )
  }

  /**
   * An agent_session call a report names, in the form its receiver calls it (#850): the Assistant reaches agent_session
   * only through centralu_run in the `commands` tier, where the bare call it would copy from the report is refused. A
   * seat without the tool keeps the bare form the reports always named.
   */
  private agentCall(receiverId: string, args: Record<string, string>): string {
    return namedCall(this.host.toolProfileOf(receiverId), 'agent_session', args)
  }

  /**
   * Tells a session something in its conversation (#428): a report, or Centralu's word on a request that did not go. Never while this host is
   * leaving. Handing over, a report whose mark the store keeps is the next host's to give (#646); one held only in memory (a linked machine's,
   * #723) and a notice like these are dropped in that window, as anything said then would be. Quitting, the next start tells what the quit cut
   * (#698), where a word now would read "failed" and could wake a sleeping session on the way out. Never to a session that is gone, and it never
   * throws: the session may be asleep or deleted, and a notice must not destabilize the host.
   *
   * `relayed`: the text is about another session (`from`), stored and shown as from it. The model reads `forModel`, the words Centralu wrote,
   * with the source's id (#1186), so a note that was not delivered, a card waiting on it or a link that dropped reaches it: every such text is
   * Centralu's but a report's last response, which the report leaves out of `forModel` (#120).
   *
   * A notice that could not be delivered (a session that cannot be woken: its tool fails to start) is kept, said in the log, and delivered once
   * the session takes a message again (`deliverHeld`, #1186). Kept in memory only: a host swap in between loses it.
   */
  async tellSession(
    sessionId: string,
    text: string,
    from: { sessionId: string; name: string },
    relayed: boolean,
    forModel: string = text,
    /** Told when it went in, now or from the held notices */
    onDelivered?: () => void,
  ): Promise<boolean> {
    if (this.host.disposing || !this.host.meta.has(sessionId)) return false
    const modelText = `${forModel}\nsourceSessionId: ${from.sessionId}`
    try {
      await this.host.deliver(sessionId, text, undefined, from, relayed, undefined, 'inline', undefined, undefined, relayed ? modelText : undefined)
      onDelivered?.()
      return true
    } catch (e) {
      // The session may be asleep or deleted — a notice must not destabilize the host
      if (this.host.disposing || !this.host.meta.has(sessionId)) return false
      const list = this.held.get(sessionId) ?? []
      if (list.length >= HELD_NOTICES_MAX) list.shift()
      list.push({ text, from, relayed, forModel, ...(onDelivered ? { onDelivered } : {}) })
      this.held.set(sessionId, list)
      console.error(`[sessions] ${sessionId.slice(0, 8)}: a notice about ${from.sessionId.slice(0, 8)} could not be delivered (${(e as Error).message}); kept for its next message`)
      return false
    }
  }

  /**
   * Centralu's own word to a session (#1948 B4/B5, turn-owned-by-no-one.md P10): how a request it was answered "pending" or "still under way" for
   * ended. A seat that reads mail gets it as a Centralu notice in its mail, which wakes it as mail does and is kept with its mail; a seat without
   * the mail tool (an older build's coordinator, a builder) is told in its conversation, as before mail. `relayed` is that message's: an Assistant
   * gets only a pointer to a message that is not relayed. `dedupeKey` names the event, so it is told once. Nothing is said while this host leaves,
   * as `tellSession` says nothing then: a notice kept in the mail would wake the session under the next host with what the leaving cut
   */
  tellFromCentralu(sessionId: string, text: string, dedupeKey: string, relayed: boolean): Promise<boolean> {
    if (this.host.disposing) return Promise.resolve(false)
    if (this.host.mailNotice(sessionId, text, dedupeKey)) return Promise.resolve(true)
    return this.tellSession(sessionId, text, { sessionId: HOST_SENDER, name: 'Centralu' }, relayed)
  }

  /** Notices that could not be delivered, by the session they are for (`tellSession`) */
  private readonly held = new Map<string, { text: string; from: { sessionId: string; name: string }; relayed: boolean; forModel: string; onDelivered?: () => void }[]>()

  /** The session was deleted: the notices kept for it go with it (#1186), and a cut its answer was to tell */
  forgetHeld(sessionId: string): void {
    this.held.delete(sessionId)
    this.cutsUntold.delete(sessionId)
  }

  /** The session took a message: the notices kept for it go in now, oldest first, each told as it was (#1186) */
  deliverHeld(sessionId: string): void {
    const list = this.held.get(sessionId)
    if (!list) return
    this.held.delete(sessionId)
    void (async () => {
      for (const n of list) await this.tellSession(sessionId, n.text, n.from, n.relayed, n.forModel, n.onDelivered)
    })()
  }
}

/** The most notices kept for one session that could not be woken: the oldest goes first past it */
const HELD_NOTICES_MAX = 20
