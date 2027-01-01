import type { RpcParams, Schedule } from '@cc/protocol/client'

const TARGET_PARAM = { new: 'projectId', session: 'sessionId' } as const
export type Target = keyof typeof TARGET_PARAM

const DAYS = { daily: '*', weekdays: '1-5' } as const
export const REPEATS = ['daily', 'weekdays', 'weekly', 'hourly', 'once'] as const
type Repeat = (typeof REPEATS)[number] | 'asWritten'

export type ScheduleDraft = {
  of: Schedule | null
  text: string
  target: Target | null
  ids: Record<Target, string>
  repeat: Repeat
  day: string
  date: string
  time: string
}

export type OpenForm = {
  of: Schedule | null
  fresh: ScheduleDraft
  changed: Partial<ScheduleDraft>
  saving: boolean
  error: string | null
}

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone
export const zoneElsewhere = (zone: string | undefined): string | undefined => (zone && zone !== HERE ? zone : undefined)

const twoDigits = (n: string | number): string => String(n).padStart(2, '0')
const dateOf = (d: Date): string => `${d.getFullYear()}-${twoDigits(d.getMonth() + 1)}-${twoDigits(d.getDate())}`

export function newDraft(now: Date, ids: ScheduleDraft['ids']): ScheduleDraft {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  return { of: null, text: '', target: 'new', ids, repeat: 'daily', day: '1', date: dateOf(tomorrow), time: '09:00' }
}

function readWhen({ at, every }: Pick<Schedule, 'at' | 'every'>): Partial<ScheduleDraft> & Pick<ScheduleDraft, 'repeat'> {
  const once = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(at ?? '')
  if (once) return { repeat: 'once', date: once[1], time: once[2] }
  if (every === '0 * * * *') return { repeat: 'hourly' }
  const [, minute = '', hour = '', days = ''] = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(every ?? '') ?? []
  if (!days) return { repeat: 'asWritten' }
  const time = `${twoDigits(hour)}:${twoDigits(minute)}`
  if (days === DAYS.daily) return { repeat: 'daily', time }
  return days === DAYS.weekdays ? { repeat: 'weekdays', time } : { repeat: 'weekly', day: days, time }
}

export const writtenIn = (schedule: Schedule): string | undefined => (readWhen(schedule).repeat === 'asWritten' ? (schedule.every ?? schedule.at ?? schedule.words) : undefined)

export function draftFrom(schedule: Schedule, fresh: ScheduleDraft): ScheduleDraft {
  const { to, text } = schedule
  const target = to.kind === 'new' || to.kind === 'session' ? to.kind : null
  return {
    ...fresh,
    of: schedule,
    text,
    target,
    ids: { new: target === 'new' ? (to.projectId ?? '') : fresh.ids.new, session: target === 'session' ? (to.sessionId ?? '') : fresh.ids.session },
    ...readWhen(schedule),
  }
}

export function draftNow({ of, fresh, changed }: OpenForm, kept: readonly Schedule[]): ScheduleDraft {
  const now = of && (kept.find((s) => s.id === of.id) ?? of)
  return { ...(now ? draftFrom(now, fresh) : fresh), ...changed }
}

export function whenOf({ repeat, day, date, time }: Pick<ScheduleDraft, 'repeat' | 'day' | 'date' | 'time'>): Pick<Schedule, 'at' | 'every'> {
  if (repeat === 'asWritten') return {}
  if (repeat === 'once') return { at: `${date} ${time}` }
  if (repeat === 'hourly') return { every: '0 * * * *' }
  const [hour, minute] = time.split(':').map(Number)
  return { every: `${minute} ${hour} * * ${repeat === 'weekly' ? day : DAYS[repeat]}` }
}

const aimed = (form: OpenForm): boolean => !form.of || 'target' in form.changed || 'ids' in form.changed
const timed = (form: OpenForm): boolean => !form.of || ['repeat', 'day', 'date', 'time'].some((part) => part in form.changed)

export function isComplete(form: OpenForm, { text, repeat, date, time }: ScheduleDraft, targetFound: boolean): boolean {
  const hasTime = repeat === 'asWritten' || repeat === 'hourly' || (time !== '' && (repeat !== 'once' || date !== ''))
  return text.trim() !== '' && (targetFound || !aimed(form)) && (hasTime || !timed(form))
}

export const toSave = (form: OpenForm, draft: ScheduleDraft): RpcParams<'schedules.save'> => ({
  ...(form.of && { id: form.of.id }),
  text: draft.text.trim(),
  ...(aimed(form) && draft.target && { [TARGET_PARAM[draft.target]]: draft.ids[draft.target] }),
  ...(timed(form) && whenOf(draft)),
})
