import { isDeepStrictEqual } from 'node:util'
import { cardOrTurn, errorMessage, waitStands } from '@cc/protocol'
import type { MailRow, MailStore } from '../dev-services/store/mailbox.js'
import { isPerson, ownSessionId } from '../kernel/address.js'
import { isStarred } from '../kernel/rpc-error.js'
import type { StartOutcome } from '../sessions/port.js'
import type { ReceiverState } from './delivery.js'
import { SCHEDULED, type Mailbox } from './mailbox.js'
import { MailRefused, type SendPort } from './port.js'
import { begun, callsApp, lastSent, startsNew, type Kept, type Run, type ScheduledCall, type ScheduleList } from './schedule-list.js'
import type { ScheduleView, ScheduleViewHost } from './schedule-view.js'

export type ScheduleSessions = {
  startAs(caller: string, asked: { task: string; project?: string }): Promise<StartOutcome>
  startForPerson(projectId: string, task: string): Promise<{ child: { id: string } } | { error: string }>
  archiveIfAtRest(sessionId: string): Promise<unknown>
  callApp(maker: string | null, call: ScheduledCall): Promise<string>
}

export type ScheduleRunsHost = Pick<ScheduleViewHost, 'hostId' | 'session'> & {
  now(): number
  mailbox: Mailbox
  records: Pick<MailStore, 'messages'>
  mail: SendPort
  sessions: ScheduleSessions
  receiver(id: string): ReceiverState
  hears(person: string): boolean
  personWroteSince(sessionId: string, since: number): boolean
  foreign(address: string): boolean
}

type Sent = Pick<Run, 'sessionId' | 'mailId' | 'runId'>
export type NotRun = { why: string; waits: boolean }

class DealtWith extends Error {}

export class ScheduleRuns {
  private readonly bornAt: number

  constructor(
    private readonly d: ScheduleRunsHost,
    private readonly list: ScheduleList,
    private readonly view: ScheduleView,
  ) {
    this.bornAt = d.now()
  }

  async run(s: Kept): Promise<NotRun | null> {
    const at = this.d.now()
    const begin = (over: Partial<Run> = {}) => {
      if (!isDeepStrictEqual(this.list.find(s.id), s)) throw new DealtWith()
      this.list.note(s.id, { at, result: 'sent', sessionId: null, mailId: null, ...over })
    }
    try {
      const away = this.awayFrom(s)
      if (away) return { why: this.wordsOf(away, s), waits: true }
      const sent = await this.send(s, begin)
      this.list.note(s.id, { at, result: 'sent', ...sent })
      return null
    } catch (e) {
      if (e instanceof DealtWith) return null
      const why = e instanceof MailRefused ? this.wordsOf(e, s) : errorMessage(e)
      this.list.note(s.id, { at, result: 'failed', sessionId: null, mailId: null, why })
      return { why, waits: false }
    }
  }

  private wordsOf(e: MailRefused, s: Kept): string {
    return this.d.mailbox.texts.refused(e.refusal, this.d.mailbox.reads.view(s.by))
  }

  private awayFrom(s: Kept): MailRefused | null {
    const caller = isPerson(s.by) ? null : ownSessionId(s.by, this.d.hostId)
    return caller === null || s.to === 'self' || startsNew(s.to) || callsApp(s.to) ? null : this.d.mail.awayFrom(caller, s.to)
  }

  private async send(s: Kept, begin: (over?: Partial<Run>) => void): Promise<Sent> {
    const caller = ownSessionId(s.by, this.d.hostId)
    const maker = isPerson(s.by) ? null : caller
    if ((callsApp(s.to) || startsNew(s.to)) && maker === null && !this.d.hears(s.by)) throw new MailRefused({ why: 'cannot_write', to: s.by, reason: 'elsewhere' })
    if (callsApp(s.to)) {
      begin()
      return { sessionId: null, mailId: null, runId: await this.d.sessions.callApp(maker, s.to) }
    }
    if (startsNew(s.to)) {
      begin()
      await this.archiveEarlier(s)
      return this.startNew(s, s.to.project, maker)
    }
    if (s.to === 'self') {
      return this.d.mailbox.run(() => {
        const sent = { mailId: this.d.mailbox.notice(s.by, { body: this.d.mailbox.texts.scheduled(s.text), facts: {} })?.id ?? null, sessionId: caller }
        begin(sent)
        return sent
      })
    }
    const mail = { text: s.text, needsReply: s.needsReply, ...(s.choices ? { choices: s.choices } : {}) }
    const sessionId = this.view.aimedAt(s)
    if (maker === null) return { mailId: this.d.mailbox.send(s.by, { ...mail, to: this.view.address(sessionId ?? ''), origin: SCHEDULED, also: (mailId) => begin({ mailId, sessionId }) }).id, sessionId }
    const sent = await this.d.mail.send(maker, { ...mail, to: s.to, also: (mailId) => begin(mailId === null ? {} : { mailId, sessionId }) })
    return { mailId: sent.id, sessionId: ownSessionId(sent.to, this.d.hostId) }
  }

  private async startNew(s: Kept, project: string | null, maker: string | null): Promise<Sent> {
    if (maker !== null) {
      const r = await this.d.sessions.startAs(maker, { task: s.text, ...(project === null ? {} : { project }) })
      if (r.state === 'refused') throw new Error(r.text)
      return { sessionId: r.session.id, mailId: r.taskMail }
    }
    const r = await this.d.sessions.startForPerson(project ?? '', s.text)
    if ('error' in r) throw new Error(r.error)
    return { sessionId: r.child.id, mailId: this.d.mailbox.send(s.by, { to: this.view.address(r.child.id), text: s.text, needsReply: true, origin: SCHEDULED }).id }
  }

  private async archiveEarlier(s: Kept): Promise<void> {
    for (const { sessionId, at } of s.runs) {
      if (sessionId === null || this.d.personWroteSince(sessionId, at)) continue
      await this.d.sessions.archiveIfAtRest(sessionId).catch((e: unknown) => {
        if (!isStarred(e)) console.error(`[mail] an earlier run of the schedule ${s.id} was not archived: ${errorMessage(e)}`)
      })
    }
  }

  starts(s: Kept): boolean {
    const last = lastSent(s)
    return last !== undefined && !begun(last) && last.at >= this.bornAt
  }

  stillWorks(s: Kept): boolean {
    const last = lastSent(s)
    if (last && !begun(last)) return this.starts(s)
    const receiver = last?.sessionId ? this.d.receiver(last.sessionId) : undefined
    if (!last || (receiver?.kind === 'ready' && receiver.stoppedAt !== undefined)) return false
    const mail = last.mailId === null ? undefined : this.d.records.messages.message(last.mailId)
    if (mail && this.isOpen(mail)) return true
    if (!startsNew(s.to) && mail && this.rowOf(mail)?.settled === 'answered') return false
    const session = last.sessionId ? this.d.session(last.sessionId) : undefined
    return session !== undefined && (cardOrTurn(session) !== null || waitStands(session.interruption))
  }

  private rowOf(mail: MailRow) {
    return this.d.records.messages.recipients(mail.id)[0]
  }

  private isOpen(mail: MailRow): boolean {
    const row = this.rowOf(mail)
    if (!row || row.settled !== null) return false
    const unread = isPerson(row.recipient) ? row.readAt === null : row.deliveredAt === null || (this.d.foreign(row.recipient) && row.deliveredAt === mail.createdAt)
    return unread || (mail.needsReply && row.answerId === null)
  }

  tellFailed(s: Kept, why: string): void {
    const body = this.d.mailbox.texts.scheduleFailed({ text: s.text, words: this.view.wordsOf(s), once: s.at !== undefined, why })
    this.d.mailbox.notice(s.by, { body, facts: {}, dedupeKey: `schedule:${s.id}:${lastSent(s)?.at ?? 0}` })
  }
}
