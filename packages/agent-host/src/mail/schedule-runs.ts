import { cardOrTurn, errorMessage, waitStands } from '@cc/protocol'
import type { MailRow, MailStore } from '../dev-services/store/mailbox.js'
import { PERSON, isPerson, ownSessionId } from '../kernel/address.js'
import { isStarred } from '../kernel/rpc-error.js'
import type { AgentStarted } from '../sessions/children/port.js'
import type { StartOutcome } from '../sessions/port.js'
import type { ReceiverState } from './delivery.js'
import { SCHEDULED, type Mailbox } from './mailbox.js'
import { MailRefused, type SendPort } from './port.js'
import { lastSent, startsNew, type Kept, type Run, type ScheduleList } from './schedule-list.js'
import type { ScheduleView, ScheduleViewHost } from './schedule-view.js'

export type ScheduleSessions = {
  startAs(caller: string, asked: { task: string; project?: string }): Promise<StartOutcome>
  startForPerson(projectId: string, task: string): Promise<AgentStarted>
  archiveIfAtRest(sessionId: string): Promise<unknown>
}

export type ScheduleRunsHost = Pick<ScheduleViewHost, 'hostId' | 'now' | 'session'> & {
  mailbox: Mailbox
  records: Pick<MailStore, 'messages'>
  mail: SendPort
  sessions: ScheduleSessions
  receiver(id: string): ReceiverState
  hears(person: string): boolean
  personWroteSince(sessionId: string, since: number): boolean
}

type Sent = Pick<Run, 'sessionId' | 'mailId'>

class DealtWith extends Error {}

export class ScheduleRuns {
  constructor(
    private readonly d: ScheduleRunsHost,
    private readonly list: ScheduleList,
    private readonly view: ScheduleView,
  ) {}

  async run(s: Kept, wanted: (now: Kept) => boolean): Promise<string | null> {
    const at = this.d.now()
    const begin = (over: Partial<Run> = {}) => {
      const now = this.list.find(s.id)
      if (!now || !wanted(now)) throw new DealtWith()
      this.list.note(s.id, { at, result: 'sent', sessionId: null, mailId: null, ...over })
    }
    try {
      const sent = await this.send(s, begin)
      this.list.note(s.id, { at, result: 'sent', ...sent })
      return null
    } catch (e) {
      if (e instanceof DealtWith) return null
      const why = e instanceof MailRefused ? this.d.mailbox.texts.refused(e.refusal, this.d.mailbox.reads.view(s.by)) : errorMessage(e)
      this.list.note(s.id, { at, result: 'failed', sessionId: null, mailId: null, why })
      return why
    }
  }

  private async send(s: Kept, begin: (over?: Partial<Run>) => void): Promise<Sent> {
    const caller = ownSessionId(s.by, this.d.hostId)
    const maker = isPerson(s.by) ? null : caller
    if (startsNew(s.to)) {
      if (maker === null && !this.d.hears(s.by)) throw new MailRefused({ why: 'cannot_write', to: s.by, reason: 'elsewhere' })
      begin()
      await this.archiveLast(s)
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
    const sent = await this.d.mail.send(maker, { ...mail, to: s.to, also: (mailId) => begin({ mailId, sessionId }) })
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

  private async archiveLast(s: Kept): Promise<void> {
    const last = lastSent(s)
    if (!last?.sessionId || this.d.personWroteSince(last.sessionId, last.at)) return
    await this.d.sessions.archiveIfAtRest(last.sessionId).catch((e: unknown) => {
      if (!isStarred(e)) console.error(`[mail] the run before of the schedule ${s.id} was not archived: ${errorMessage(e)}`)
    })
  }

  stillWorks(s: Kept): boolean {
    const last = lastSent(s)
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
    return (row.recipient === PERSON ? row.readAt : row.deliveredAt) === null || (mail.needsReply && row.answerId === null)
  }

  tellFailed(s: Kept, why: string): void {
    const body = this.d.mailbox.texts.scheduleFailed({ text: s.text, words: this.view.wordsOf(s), once: s.at !== undefined, why })
    this.d.mailbox.notice(s.by, { body, facts: {}, dedupeKey: `schedule:${s.id}:${lastSent(s)?.at ?? 0}` })
  }
}
