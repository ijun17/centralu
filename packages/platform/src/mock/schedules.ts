import type { Schedule, ScheduleParty } from '@cc/protocol/client'
import type { HostCalls } from '../ports/index.js'
import type { MockClock } from './clock.js'
import type { Emit } from './event-bus.js'
import { mockError } from './mock-error.js'

const HOUR_MS = 3_600_000
const PERSON: ScheduleParty = { kind: 'person', sessionId: null, projectId: null, name: null }

export type MockSchedule = Partial<Schedule> & Pick<Schedule, 'text'>

export class SchedulesMock {
  private readonly kept = new Map<string, Schedule>()

  constructor(
    private readonly clock: MockClock,
    private readonly emit: Emit,
    private readonly sessionName: (sessionId: string) => string | null,
  ) {}

  seed(spec: MockSchedule): string {
    const id = spec.id ?? `s_${this.clock.next()}`
    const paused = spec.paused ?? false
    this.kept.set(id, {
      to: { kind: 'new', sessionId: null, projectId: null, name: null },
      by: PERSON,
      every: '0 9 * * *',
      words: 'Every day at 09:00',
      zone: 'UTC',
      next: paused ? null : this.clock.now() + HOUR_MS,
      runs: [],
      can: ['run', paused ? 'resume' : 'pause', 'edit', 'delete'],
      machine: null,
      ...spec,
      id,
      paused,
    })
    this.emit({ type: 'schedules_changed' })
    return id
  }

  private must(id: string): Schedule {
    const s = this.kept.get(id)
    if (!s) throw mockError(`There is no schedule ${id}.`, 'refused')
    return s
  }

  readonly schedules: HostCalls['schedules'] = {
    list: async () => ({ schedules: [...this.kept.values()] }),
    save: async ({ id, text, sessionId, projectId, appId, tool, at, every }) => {
      const before = id === undefined ? undefined : this.must(id)
      const aimed = before === undefined || sessionId !== undefined || projectId !== undefined || appId !== undefined
      const kind = appId !== undefined ? 'miniapp' : sessionId !== undefined ? 'session' : 'new'
      const to = !aimed ? before.to : { kind, sessionId: sessionId ?? null, projectId: projectId ?? null, name: appId ?? (sessionId === undefined ? null : this.sessionName(sessionId)), ...(appId !== undefined && { appId, tool }) }
      const when = before && at === undefined && every === undefined ? { at: before.at, every: before.every, words: before.words } : { at, every, words: at ?? every ?? '' }
      return this.must(this.seed({ ...before, text, to, ...when }))
    },
    act: async ({ id, act }) => {
      const s = this.must(id)
      if (act === 'delete') {
        this.kept.delete(id)
        this.emit({ type: 'schedules_changed' })
      } else if (act === 'run') this.seed({ ...s, runs: [{ at: this.clock.now(), result: 'sent', sessionId: s.to.sessionId, mailId: null }, ...s.runs].slice(0, 5) })
      else {
        const { next: _next, can: _can, ...kept } = s
        this.seed({ ...kept, paused: act === 'pause' })
      }
    },
  }
}
