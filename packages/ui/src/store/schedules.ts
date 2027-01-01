import { errorMessage, liveBackgroundTasks, type Schedule } from '@cc/protocol/client'
import type { SessionSummary } from '@cc/core'
import { coalescedRead } from './single-flight.js'
import type { AppState, StoreGet, StoreSet } from './state.js'
import type { SchedulesSlice } from './state/schedules.js'

const withSchedule =
  (id: string, now?: Schedule) =>
  ({ schedules }: Pick<AppState, 'schedules'>) => ({
    schedules: schedules && { ...schedules, schedules: [...schedules.schedules.filter((s) => s.id !== id), ...(now ? [now] : [])] },
  })

export const scheduleActions = (set: StoreSet, get: StoreGet): Omit<SchedulesSlice, 'schedules'> => ({
  refreshSchedules() {
    let asked = get().schedules
    return coalescedRead(
      'schedules',
      get,
      (platform) => {
        asked = get().schedules
        return platform.schedules.list().catch((e: unknown) => ({ trouble: errorMessage(e) }))
      },
      (read) => {
        if (asked !== get().schedules) return true
        set((s) => ({ schedules: 'trouble' in read ? { schedules: [], ...s.schedules, ...read } : read }))
      },
    )
  },

  async saveSchedule(wanted) {
    const saved = await get().platform?.schedules.save(wanted)
    if (saved) set(withSchedule(saved.id, saved))
  },

  async actOnSchedule(id, act) {
    try {
      await get().platform?.schedules.act({ id, act })
      if (act === 'delete') set(withSchedule(id))
    } catch (e) {
      set({ toast: `Could not ${act} the schedule: ${errorMessage(e)}` })
    }
  },
})

type Listed = Pick<AppState, 'schedules' | 'sessions'>

const timersOf = (session: SessionSummary) => liveBackgroundTasks(session.backgroundTasks).filter((task) => task.timer)

export type StartsByItself = Schedule & { ownTimer?: true }

function ownTimers(session: SessionSummary): StartsByItself[] {
  const party = { kind: 'session', sessionId: session.id, projectId: null, name: session.name }
  return timersOf(session).map((task) => ({
    id: `${session.id}/${task.id}`,
    text: task.description,
    to: party,
    by: party,
    words: '',
    zone: '',
    next: null,
    paused: false,
    runs: [],
    can: [],
    machine: session.machine ?? null,
    ownTimer: true,
  }))
}

const startOrder = (s: Schedule): number => s.next ?? (s.paused ? Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER - 1)

export function scheduleRows({ schedules, sessions }: Listed): StartsByItself[] {
  return [...(schedules?.schedules ?? []), ...Object.values(sessions).flatMap(ownTimers)].sort((a, b) => startOrder(a) - startOrder(b) || a.text.localeCompare(b.text))
}

export function startByThemselves({ schedules, sessions }: Listed): number {
  const kept = (schedules?.schedules ?? []).filter((s) => !s.paused && s.next !== null).length
  return Object.values(sessions).reduce((sum, session) => sum + timersOf(session).length, kept)
}
