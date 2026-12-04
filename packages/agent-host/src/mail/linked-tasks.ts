import type { MailboxRecords } from '../dev-services/store/mailbox.js'
import { parseAddress } from './address.js'
import type { AcrossSent } from './across-core.js'
import type { MailAcross } from './across.js'
import type { Mailbox } from './mailbox.js'
import type { MessageService, TaskAcross } from './messages.js'
import { raceBound } from '../timing.js'

/*
 * Work a hub's session gives a session on a linked machine, as a task across the link (#1948 step 6): what the links' start, ask and
 * stop read of it. The local mailbox has no tasks (#2633); this stays for the links until the remote mailbox replaces it (#2633 step 8).
 */

/** How a task given a session on another computer stands, as its copy here says (`LinkedTasks.standing`) */
export type TaskStanding =
  | { state: 'open' }
  /** Centralu's report on it came back from the other side: how its turn ended (`TurnReport`'s facts), and to whom it was written */
  | { state: 'reported'; outcome: string; answer?: string; error?: string; reason?: string; owner: string }
  /** It ended with no report: withdrawn here, or released there (a stop, the session gone), as the other side's receipts say */
  | { state: 'ended'; why: string }

/** Why a task across did not finish, as its standing says (ended with no report, or a report that it failed or was stopped), or null */
export function unfinished(s: TaskStanding): string | null {
  if (s.state === 'ended') return `its task there ended with no report (${s.why})`
  return s.state === 'reported' && (s.outcome === 'failed' || s.outcome === 'stopped') ? (s.error ?? s.reason ?? s.outcome) : null
}

/**
 * Work a session here gives a session on another computer (#1948 step 6, docs/plans/mailbox.md §10.6): a task across the link (`MailAcross.sendTask`), which
 * that computer's delivery gives the session and its engine reports; the report comes back as a local child's, answering the copy here. What start_agent,
 * agent_session, send_to_session and ask_project read and do of it, by session id (a hub's session, on a machine, by its address)
 */
export type LinkedTasks = {
  send(callerId: string, childId: string, text: string, task: TaskAcross): Promise<AcrossSent>
  /** The caller's newest task to the child that is not settled, by id */
  open(callerId: string, childId: string): string | undefined
  standing(taskId: string): TaskStanding
  /** Waits up to `boundMs` for the task to stand otherwise than open, or for `until`: `bound` past it, `aborted` when `signal` ends the wait */
  settled(taskId: string, boundMs: number, o?: { signal?: AbortSignal | undefined; until?: Promise<void> }): Promise<'settled' | 'bound' | 'aborted'>
  /**
   * The caller's ask_project tasks, newest first: open, or reported to a caller not given the report yet. The session each went to by its id as this host
   * prints it (`MailReach.shownId`: a linked machine's `<machine>.<id>`, a hub's `<label>.<id>`), its address and its name
   */
  asks(callerId: string): { taskId: string; sessionId: string; to: string; name: string }[]
  /** A session's address as this host prints it, as `asks` does */
  shown(address: string): string
  /** Why work cannot go to a linked machine's session now (`MailAcross.taskRefusal`), or null */
  refusal(childId: string): string | null
  /** On a machine: the copy of the task a hub wrote for the caller's ask (`HubAskResult.taskId`) to its session `to`, so the report it sends answers it */
  keep(callerId: string, to: string, taskId: string, text: string): void
  /** As `MailAcross.holdReports` */
  holdReports(taskId: string): (carried: boolean) => void
  /** On a hub: the asks not given yet of the sessions whose ids start with `prefix` (a machine's, `<machine>.`) are withdrawn, as its switch goes off (#550). How many */
  withdrawAsks(prefix: string): number
  /** The answer the newest report on the caller's tasks to the child kept, if one came back */
  lastAnswer(callerId: string, childId: string): string | undefined
  /** The caller withdraws its open tasks to the child (`agent_session stop`), or only `taskId` (a cancelled ask_project); the withdrawal crosses by the receipts. How many */
  withdraw(callerId: string, childId: string, taskId?: string): number
  /** The child is gone for good with its machine (removed from Centralu): the replies it owed end, and their senders are told (W19) */
  gone(childId: string): void
}

/** How many of the latest messages to or from a linked child `lastAnswer` reads for the caller's newest task */
const LAST_ANSWER_SCAN = 50

export function linkedTasksOf(mail: MessageService, mailbox: Pick<Mailbox, 'stopped'>, records: MailboxRecords, across: Pick<MailAcross, 'sendTask' | 'taskRefusal' | 'keepAsk' | 'holdReports'>, changes: (listener: () => void) => () => void): LinkedTasks {
  const tasksTo = (caller: string, child: string) => records.watchedFrom(caller).filter((r) => r.recipient === child && records.message(r.messageId)?.kind === 'task')
  const standing = (taskId: string): TaskStanding => {
    const report = records.reportsOn(taskId).at(-1)
    if (report) {
      const f = report.facts
      const [answer, error, reason] = [f.answer, f.error, f.reason]
      return {
        state: 'reported', outcome: typeof f.outcome === 'string' ? f.outcome : 'finished', owner: records.recipients(report.id)[0]?.recipient ?? '',
        ...(typeof answer === 'string' ? { answer } : {}), ...(typeof error === 'string' ? { error } : {}), ...(typeof reason === 'string' ? { reason } : {}),
      }
    }
    // A task across has one recipient, the session there; none once a held one was dropped or refused
    const row = records.recipients(taskId)[0]
    if (row && row.settled === null && row.releasedAt === null) return { state: 'open' }
    return { state: 'ended', why: row?.releasedWhy ?? row?.settled ?? 'gone' }
  }
  return {
    send: (callerId, childId, text, task) => across.sendTask(callerId, mail.sessionAddress(childId), text, task),
    open: (callerId, childId) => records.newestTask(mail.sessionAddress(callerId), childId.startsWith('session:') ? childId : mail.sessionAddress(childId))?.id,
    standing,
    settled: async (taskId, boundMs, o = {}) => {
      let end!: () => void
      const ended = new Promise<void>((resolve) => (end = resolve))
      const check = () => {
        if (standing(taskId).state !== 'open') end()
      }
      // Told inside the write that changed a row: read once it is done
      const off = changes(() => queueMicrotask(check))
      check()
      try {
        const r = await raceBound(o.until ? Promise.race([ended, o.until]) : ended, boundMs, o.signal)
        return r === 'bound' || r === 'aborted' ? r : 'settled'
      } finally {
        off()
      }
    },
    asks: (callerId) => {
      const caller = mail.sessionAddress(callerId)
      const ask = (id: string | null) => {
        const m = id === null ? undefined : records.message(id)
        const to = m?.kind === 'task' && m.origin === 'ask_project' && m.sender === caller ? records.recipients(m.id)[0]?.recipient : undefined
        if (!m || !to || parseAddress(to)?.kind !== 'session') return []
        return [{ taskId: m.id, sessionId: mail.shownId(to), to, name: mail.labelOf(to), at: m.createdAt }]
      }
      const found = [
        ...records.watchedFrom(caller).flatMap((r) => ask(r.messageId)),
        ...records.pendingFor(caller, Number.MAX_SAFE_INTEGER).flatMap((p) => (p.message.kind === 'report' ? ask(p.message.replyTo) : [])),
      ]
      return found.filter((a, i) => found.findIndex((b) => b.taskId === a.taskId) === i).sort((a, b) => b.at - a.at).map(({ at: _at, ...a }) => a)
    },
    shown: (address) => mail.shownId(address),
    refusal: (childId) => across.taskRefusal(mail.sessionAddress(childId))?.text ?? null,
    keep: (callerId, to, taskId, text) => across.keepAsk(mail.sessionAddress(callerId), to, taskId, text),
    holdReports: (taskId) => across.holdReports(taskId),
    withdrawAsks: (prefix) => {
      const from = mail.sessionAddress(prefix)
      const waiting = records.dueRecipients().flatMap((r) => records.pendingFor(r, Number.MAX_SAFE_INTEGER).map((p) => p.message))
      return waiting.filter((m) => m.kind === 'task' && m.origin === 'ask_project' && m.sender.startsWith(from)).reduce((n, m) => n + records.settle(m.id, 'all', 'withdrawn', Date.now()), 0)
    },
    lastAnswer: (callerId, childId) => {
      const [caller, child] = [mail.sessionAddress(callerId), mail.sessionAddress(childId)]
      const task = records.feedOf(child, { limit: LAST_ANSWER_SCAN }).find((m) => m.kind === 'task' && m.sender === caller)
      const answer = task ? records.reportsOn(task.id).at(-1)?.facts.answer : undefined
      return typeof answer === 'string' ? answer : undefined
    },
    withdraw: (callerId, childId, taskId) => {
      const caller = mail.sessionAddress(callerId)
      return tasksTo(caller, mail.sessionAddress(childId)).filter((r) => taskId === undefined || r.messageId === taskId).reduce((n, r) => n + records.settle(r.messageId, 'all', 'withdrawn', Date.now()), 0)
    },
    gone: (childId) => mailbox.stopped(mail.sessionAddress(childId), { why: 'archived' }),
  }
}
