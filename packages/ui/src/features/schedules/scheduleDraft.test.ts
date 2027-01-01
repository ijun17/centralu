import { describe, expect, it } from 'vitest'
import type { Schedule } from '@cc/protocol/client'
import { draftFrom, draftNow, isComplete, newDraft, REPEATS, toSave, whenOf, writtenIn, type OpenForm, type ScheduleDraft } from './scheduleDraft.js'

const FRESH = newDraft(new Date(2026, 11, 31, 23, 50), { new: 'p-here', session: 's-here' })
const nobody = { sessionId: null, projectId: null, name: null }
const kept = (part: Partial<Schedule>): Schedule => ({
  id: 's_1', text: 'Count the words', to: { ...nobody, kind: 'new', projectId: 'p1' }, by: { ...nobody, kind: 'person' },
  words: '', zone: 'UTC', next: 0, paused: false, runs: [], can: [], machine: null, ...part,
})

const open = (of: Schedule | null, changed: Partial<ScheduleDraft> = {}): OpenForm => ({ of, fresh: FRESH, changed, saving: false, error: null })
const saved = (form: OpenForm, now: Schedule[] = []) => toSave(form, draftNow(form, now))
const ready = (form: OpenForm, targetFound = true) => isComplete(form, draftNow(form, []), targetFound)

describe('a new schedule', () => {
  it('offers tomorrow, every day at nine, over the end of a year too', () => {
    expect(FRESH).toMatchObject({ of: null, repeat: 'daily', date: '2027-01-01', time: '09:00' })
  })

  it('goes to the host as the kind of target that is picked, with its words trimmed', () => {
    const text = '  Count the words \n'
    expect(saved(open(null, { text }))).toEqual({ text: 'Count the words', projectId: 'p-here', every: '0 9 * * *' })
    expect(saved(open(null, { text, target: 'session' }))).toEqual({ text: 'Count the words', sessionId: 's-here', every: '0 9 * * *' })
  })
})

describe('when it runs', () => {
  const at = (part: Partial<ScheduleDraft>) => whenOf({ ...FRESH, ...part })

  it('is written for each repeat the form offers', () => {
    const time = '18:05'
    expect(at({ repeat: 'daily', time })).toEqual({ every: '5 18 * * *' })
    expect(at({ repeat: 'weekdays', time })).toEqual({ every: '5 18 * * 1-5' })
    expect(at({ repeat: 'weekly', day: '0', time })).toEqual({ every: '5 18 * * 0' })
    expect(at({ repeat: 'hourly', time })).toEqual({ every: '0 * * * *' })
    expect(at({ repeat: 'once', date: '2027-02-28', time })).toEqual({ at: '2027-02-28 18:05' })
  })

  it('reads back as the same choice, at every hour and on every day', () => {
    for (const repeat of REPEATS)
      for (const day of ['0', '1', '2', '3', '4', '5', '6'])
        for (let hour = 0; hour < 24; hour++) {
          const when = at({ repeat, day, time: `${String(hour).padStart(2, '0')}:07` })
          const again = draftFrom(kept(when), FRESH)
          expect(again.repeat, JSON.stringify(when)).toBe(repeat)
          expect(whenOf(again)).toEqual(when)
          expect(writtenIn(kept(when))).toBeUndefined()
        }
  })

  it.each(['*/20 8-18 * * 1-5', '0 9 1 * *', '0 9,17 * * *', '30 * * * *', '0 9 * * 7', '0 9 * * 1,3'])('is shown as written where the form has no choice for it: %s', (every) => {
    const schedule = kept({ every })
    expect(writtenIn(schedule)).toBe(every)
    expect(draftFrom(schedule, FRESH).repeat).toBe('asWritten')
    expect(saved(open(schedule, { repeat: 'asWritten' }))).toEqual({ id: 's_1', text: 'Count the words' })
    expect(saved(open(schedule, { repeat: 'daily' }))).toMatchObject({ every: '0 9 * * *' })
  })

  it('has its words where neither form is known', () => {
    expect(writtenIn(kept({ words: 'At every full moon' }))).toBe('At every full moon')
  })
})

describe('a change', () => {
  const daily = kept({ every: '0 9 * * *' })

  it('sends only what the person touched, so the host keeps the rest as it is there', () => {
    expect(saved(open(daily, { text: 'Count the pages' }))).toEqual({ id: 's_1', text: 'Count the pages' })
    expect(saved(open(daily, { time: '18:05' }))).toEqual({ id: 's_1', text: 'Count the words', every: '5 18 * * *' })
    expect(saved(open(daily, { target: 'session' }))).toEqual({ id: 's_1', text: 'Count the words', sessionId: 's-here' })
    expect(saved(open(daily, { ids: { new: 'p2', session: '' } }))).toEqual({ id: 's_1', text: 'Count the words', projectId: 'p2' })
  })

  it('is made on the schedule as it is now, not as it was when the form opened', () => {
    const now = kept({ every: '30 18 * * 1-5', text: 'Count the pages' })
    expect(draftNow(open(daily), [kept({ id: 's_2' }), now])).toMatchObject({ repeat: 'weekdays', time: '18:30', text: 'Count the pages' })
    expect(saved(open(daily, { time: '07:00' }), [now])).toEqual({ id: 's_1', text: 'Count the pages', every: '0 7 * * 1-5' })
  })

  it('keeps what the form opened with when the schedule left the list', () => {
    expect(draftNow(open(daily, { text: 'Count the pages' }), [])).toMatchObject({ text: 'Count the pages', repeat: 'daily', ids: { new: 'p1' } })
  })
})

describe('who does it', () => {
  it('is what the schedule has, and the other kind starts at the place on screen', () => {
    const draft = draftFrom(kept({ to: { ...nobody, kind: 'session', sessionId: 's2', projectId: 'p2' } }), FRESH)
    expect([draft.target, draft.ids]).toEqual(['session', { new: 'p-here', session: 's2' }])
  })

  it.each(['person', 'something-later'])('is neither choice for a schedule to another kind (%s), and stays what it is unless the person picks one', (kind) => {
    const schedule = kept({ every: '0 9 * * *', to: { ...nobody, kind, projectId: 'p1' } })
    expect(draftFrom(schedule, FRESH).target).toBeNull()
    expect(ready(open(schedule, { text: 'Count the pages' }), false)).toBe(true)
    expect(saved(open(schedule, { text: 'Count the pages' }))).toEqual({ id: 's_1', text: 'Count the pages' })
    expect(saved(open(schedule, { target: 'new' }))).toMatchObject({ projectId: 'p-here' })
  })
})

describe('the form can be saved', () => {
  const words = { text: 'Count the words' }

  it('with words, a target that is there, and the date and time its repeat needs', () => {
    expect(ready(open(null, words))).toBe(true)
    expect(ready(open(null, words), false)).toBe(false)
    expect(ready(open(null, { text: ' \n' }))).toBe(false)
    expect(ready(open(null, { ...words, time: '' }))).toBe(false)
    expect(ready(open(null, { ...words, time: '', repeat: 'hourly' }))).toBe(true)
    expect(ready(open(null, { ...words, date: '' }))).toBe(true)
    expect(ready(open(null, { ...words, date: '', repeat: 'once' }))).toBe(false)
  })

  it('when what it lacks was not touched', () => {
    const gone = kept({ every: '0 9 * * *' })
    expect(ready(open(gone, words), false)).toBe(true)
    expect(ready(open(gone, { target: 'session' }), false)).toBe(false)
    expect(ready(open(gone, { time: '' }))).toBe(false)
  })
})
