import { isDeepStrictEqual } from 'node:util'
import { errorMessage, type Schedule, type ScheduleAct } from '@cc/protocol'
import { PERSON, PERSON_ID, isPerson, sessionAddress } from '../kernel/address.js'
import { UlidMaker } from '../kernel/ids.js'
import { rpcError } from '../kernel/rpc-error.js'
import { MailRefused, type AgentSchedules, type MovedSchedule, type ScheduleFault, type ScheduleTo, type ScheduleWanted } from './port.js'
import { checkedBody, checkedChoices, kindRefusal } from './rules.js'
import { ScheduleList, dueAt, startsNew, type Kept, type When } from './schedule-list.js'
import { ScheduleRuns, type ScheduleRunsHost } from './schedule-runs.js'
import { momentOf, momentText, nextOf, readZoneAgain, repeatOf } from './schedule-times.js'
import { ScheduleView, type ScheduleViewHost } from './schedule-view.js'
import type { SchedulesDoor } from './schedules-rpc.js'
import type { ListSettings } from './untold.js'

export type SchedulesHost = ScheduleViewHost & ScheduleRunsHost & { settings: ListSettings; changed(): void }

type Given = { [K in 'at' | 'every' | 'sessionId' | 'projectId']?: string | undefined }

export class Schedules implements SchedulesDoor {
  private readonly ulids = new UlidMaker()
  private readonly kept: ScheduleList
  private readonly view: ScheduleView
  private readonly runs: ScheduleRuns

  constructor(private readonly d: SchedulesHost) {
    this.kept = new ScheduleList(d.settings, () => d.changed())
    this.view = new ScheduleView(d)
    this.runs = new ScheduleRuns(d, this.kept, this.view)
  }

  readonly agents: AgentSchedules = {
    add: (caller, wanted) => this.addAs(caller, wanted),
    list: (caller) => this.kept.all().filter((s) => s.by === this.view.address(caller) || this.view.aimedAt(s) === caller).map((s) => this.view.shown(s)),
    remove: (caller, id) => {
      const s = this.kept.find(id)
      if (s?.by !== this.view.address(caller)) throw this.refused('unknown', id)
      this.kept.remove(id)
      return this.view.shown(s)
    },
  }

  list(): Schedule[] {
    return this.kept.all().map((s) => this.view.shown(s))
  }

  save(wanted: Given & { id?: string | undefined; text: string }, hub: { id: string } | undefined): Schedule {
    return this.worded(() => {
      const before = wanted.id === undefined ? undefined : this.must(wanted.id)
      const text = this.textOf(wanted.text, before?.needsReply ?? true, before?.choices)
      const to = this.toOf(wanted, before)
      const same = before !== undefined && (wanted.at ?? wanted.every ?? null) === null || this.isWhen(before, wanted)
      const when = same ? null : this.whenOf(wanted)
      const base = before ?? { ...this.fresh(), needsReply: true, by: hub ? sessionAddress(hub.id, PERSON_ID) : PERSON }
      return this.view.shown(this.kept.put({ ...base, text, to, ...(before && !isDeepStrictEqual(to, before.to) && !(startsNew(to) && startsNew(before.to)) ? { runs: [] } : {}), ...(when && { since: this.d.now(), at: when.at, every: when.every }) }))
    })
  }

  async act(id: string, act: ScheduleAct): Promise<void> {
    const s = this.worded(() => this.must(id))
    if (act === 'delete') return this.kept.remove(id)
    if (act === 'run') {
      if (this.runs.starts(s)) return
      const failed = await this.runs.run(s)
      if (failed) throw rpcError(failed.why, 'refused')
      return
    }
    this.kept.put({ ...s, paused: act === 'pause', ...(act === 'resume' && s.every !== undefined ? { since: this.d.now() } : {}) })
  }

  sweep(): void {
    readZoneAgain()
    const now = this.d.now()
    for (const s of this.kept.all().filter((x) => (dueAt(x) ?? Infinity) <= now)) {
      if (s.every !== undefined && this.runs.stillWorks(s)) this.kept.note(s.id, { at: now, result: 'skipped', sessionId: null, mailId: null, why: 'The run before was not finished' })
      else void this.runs.run(s).then((failed) => failed && !failed.waits && this.runs.tellFailed(s, failed.why)).catch((e: unknown) => console.error(`[mail] the schedule ${s.id} failed: ${errorMessage(e)}`))
    }
  }

  endingWith(sessionId: string): string[] {
    return this.with(sessionId).map((s) => s.text)
  }

  sessionGone(sessionId: string): void {
    const gone = this.view.address(sessionId)
    const { mailbox } = this.d
    const ending = this.with(sessionId)
    const ids = new Set(ending.map((s) => s.id))
    mailbox.run(() => {
      this.kept.keep((s) => !ids.has(s.id))
      for (const s of ending) {
        if (s.by === gone || isPerson(s.by)) continue
        const about = mailbox.reads.view(s.by).party(gone) ?? { name: '', id: sessionId }
        mailbox.notice(s.by, { body: mailbox.texts.scheduleEnded({ text: s.text, words: this.view.wordsOf(s) }, about), facts: {} })
      }
    })
  }

  moved(from: string, to: string): MovedSchedule[] {
    const [was, is] = [this.view.address(from), this.view.address(to)]
    const moving = this.with(from).filter((s) => s.by === was || typeof s.to === 'object')
    for (const s of this.kept.all()) {
      const parent = s.by === was && s.to === 'parent' ? this.view.aimedAt(s) : null
      const target = typeof s.to === 'object' && this.aimsAt(s, from) ? to : parent
      const heir = { ...s, by: s.by === was ? is : s.by, to: target === null ? s.to : { sessionId: target }, runs: s.runs.map((r) => (r.sessionId === from ? { ...r, sessionId: to } : r)) }
      if (!isDeepStrictEqual(heir, s)) this.kept.put(heir)
    }
    return moving
  }

  projectGone(projectId: string): void {
    this.kept.keep((s) => !(startsNew(s.to) && s.to.project === projectId))
  }

  private aimsAt(s: Kept, sessionId: string): boolean {
    return s.to !== 'assistant' && this.view.aimedAt(s) === sessionId
  }

  private with(sessionId: string): Kept[] {
    return this.kept.all().filter((s) => s.by === this.view.address(sessionId) || this.aimsAt(s, sessionId))
  }

  private addAs(caller: string, w: ScheduleWanted): Schedule {
    if (w.to === 'self' && w.needsReply) throw this.refused('self_ask', w.text)
    if (startsNew(w.to) && (!w.needsReply || w.choices)) throw this.refused('new_task', w.text)
    const text = this.textOf(w.text, w.needsReply, w.choices)
    const choices = checkedChoices(w.choices)
    if (w.to !== 'self' && !startsNew(w.to)) this.d.mail.reaches(caller, w.to)
    return this.view.shown(this.kept.put({ ...this.fresh(), text, to: w.to, needsReply: w.needsReply, ...(choices ? { choices } : {}), by: this.view.address(caller), ...this.whenOf(w) }))
  }

  private fresh(): Pick<Kept, 'id' | 'since' | 'runs'> {
    const now = this.d.now()
    return { id: `s_${this.ulids.next(now)}`, since: now, runs: [] }
  }

  private textOf(text: string, needsReply: boolean, choices: readonly string[] | undefined): string {
    const wrong = kindRefusal(needsReply ? 'ask' : 'note', { text, choices })
    if (wrong) throw new MailRefused(wrong)
    return checkedBody(text)
  }

  private isWhen(before: Kept | undefined, { at, every }: Given): boolean {
    return before !== undefined && before.every === every && (before.at === undefined ? undefined : momentText(before.at)) === at
  }

  private whenOf({ at, every }: Given): When {
    const now = this.d.now()
    if (every !== undefined && at === undefined) {
      const repeat = repeatOf(every)
      if (!repeat || nextOf(repeat, now) === null) throw this.refused('repeat', every)
      return { every: every.trim() }
    }
    if (at === undefined || every !== undefined) throw this.refused('when', '')
    const moment = momentOf(at, now)
    if (moment === null) throw this.refused('time', at)
    if (moment <= now) throw this.refused('past', at)
    return { at: moment }
  }

  private toOf({ sessionId, projectId }: Given, before: Kept | undefined): ScheduleTo {
    if (before && (sessionId ?? projectId ?? null) === null) return before.to
    if (sessionId !== undefined) {
      if (before && this.view.aimedAt(before) === sessionId) return before.to
      if (!this.d.session(sessionId)) throw new MailRefused({ why: 'unknown_session', word: sessionId })
      return { sessionId }
    }
    if (before && startsNew(before.to) && this.view.shown(before).to.projectId === projectId) return before.to
    if (projectId === undefined || this.d.projectName(projectId) === undefined) throw this.refused('target', projectId ?? '')
    return { project: projectId }
  }

  private must(id: string): Kept {
    const s = this.kept.find(id)
    if (!s) throw this.refused('unknown', id)
    return s
  }

  private refused(fault: ScheduleFault, given: string): MailRefused {
    return new MailRefused({ why: 'bad_schedule', fault, given, clock: momentText(this.d.now()) })
  }

  private worded<T>(fn: () => T): T {
    try {
      return fn()
    } catch (e) {
      if (!(e instanceof MailRefused)) throw e
      throw rpcError(this.d.mailbox.texts.refused(e.refusal, this.d.mailbox.reads.view(PERSON)), 'refused', { retryable: false, data: { reason: e.refusal.why } })
    }
  }
}
