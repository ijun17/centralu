import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { at, hostWorld } from '../mail/mail.test-helpers.js'
import { HOUR_MS } from '../kernel/time-constants.js'
import { MAIL_TEXTS } from './mail-texts.js'
import { SCHEDULE_TEXTS } from './schedule-texts.js'

const BETA = '9b3e10f2-0000-4000-8000-000000000000'

let w: ReturnType<typeof hostWorld>
beforeEach(() => {
  vi.stubEnv('TZ', 'Asia/Seoul')
  w = hostWorld({ extra: { [BETA]: { name: 'beta two', projectId: 'p1' } }, texts: MAIL_TEXTS, clock: { t: new Date(2027, 0, 4, 8, 0).getTime() } })
  w.afterReady()
})
afterEach(() => {
  w.stop()
  vi.unstubAllEnvs()
})
const send = (from: string, args: Record<string, unknown>) => w.tool(from, 'send', { kind: 'note', text: 'Look at the run', ...args })
const only = () => w.schedules.list()[0]!

it('schedules a note to oneself, lists it and ends it', async () => {
  const r = await send('a', { to: 'self', every: '0 9 * * 1-5' })
  const { id } = only()
  expect(r.text).toBe(`Scheduled ${id} to you: Weekdays at 09:00, next Mon Jan 04 2027 09:00 (Asia/Seoul). It ends when this session is archived. To end it: mail(action="handled", args={mailId: "${id}"}).`)
  expect((await w.tool('a', 'find', { scheduled: true })).text).toBe(`- ${id} to you, Weekdays at 09:00, next Mon Jan 04 2027 09:00: "Look at the run"`)
  expect((await w.tool('b', 'find', { scheduled: true })).text).toBe('Nothing is scheduled.')
  expect(await w.tool('b', 'handled', { mailId: id })).toMatchObject({ isError: true })
  expect((await w.tool('a', 'handled', { mailId: id })).text).toBe(`Ended the schedule ${id} "Look at the run"; it runs no more.`)
  expect(w.schedules.list()).toEqual([])
})

it('refuses an ask to oneself with the corrected call', async () => {
  const r = await send('a', { to: 'self', kind: 'ask', at: '30m' })
  expect(r).toEqual({ isError: true, text: 'Not scheduled: you cannot answer yourself, so mail to "self" is a note.\nInstead: mail(action="send", args={to: "self", kind: "note", text: "…", at: "2h"}).' })
})

it.each([
  [{ to: 'self' }, /give at for one time or every for a repeat/],
  [{ to: 'new', kind: 'ask' }, /give at for one time or every for a repeat/],
  [{ to: '9b3e10f2', at: 'noon' }, /at "noon" is not a time.\nInstead: give "2027-01-03 09:00"/],
  [{ to: '9b3e10f2', at: '2027-01-04 07:00' }, /is past: it is 2027-01-04 08:00 on this computer/],
  [{ to: '9b3e10f2', every: 'daily' }, /every "daily" is no repeat with a next time/],
  [{ to: 'parent', every: '0 9 * * *' }, /you have no parent/],
  [{ to: 'nobody', every: '0 9 * * *' }, /nobody/],
  [{ to: 'new', project: 'p2', every: '0 9 * * *' }, /only the Assistant names another/],
  [{ to: '9b3e10f2', choices: ['Yes', 'No'], at: '30m' }, /choices are answers to pick from/],
])('refuses %j', async (args, why) => {
  const r = await send('a', args)
  expect(r.isError).toBe(true)
  expect(r.text).toMatch(why)
  expect(w.schedules.list()).toEqual([])
})

it.each([{ kind: 'note' }, { kind: 'ask', choices: ['A', 'B'] }])('refuses %j to a new session with the corrected call', async (given) => {
  const r = await send('a', { to: 'new', every: '0 9 * * *', ...given })
  expect(r.isError).toBe(true)
  expect(r.text).toContain('mail to "new" is an ask, without choices.\nInstead: mail(action="send", args={to: "new", kind: "ask"')
  expect(w.schedules.list()).toEqual([])
})

it('sends to a session at its time as any mail of its maker, choices included, and shows who made it to the one it goes to', async () => {
  await send('a', { to: '9b3e10f2', kind: 'ask', text: 'Ship it?', choices: ['Yes', 'No'], at: '1h' })
  expect((await w.tool(BETA, 'find', { scheduled: true })).text).toBe(`- ${only().id} to you, 2027-01-04 09:00, next Mon Jan 04 2027 09:00, made by "alpha" (a): "Ship it?"`)
  await w.advance(HOUR_MS)
  expect(w.store.mailbox.messages.feedOf(at(BETA), { limit: 5 })).toMatchObject([{ sender: at('a'), body: 'Ship it?', needsReply: true, choices: ['Yes', 'No'] }])
})

it('says what was scheduled, what did not run and what ended', () => {
  const about = { text: 'Look at the run\nand the log', words: 'Every hour' }
  expect(SCHEDULE_TEXTS.scheduled(about.text)).toBe('[Centralu] Notice: You scheduled this for now:\n> Look at the run\n> and the log')
  expect(SCHEDULE_TEXTS.scheduleFailed({ ...about, once: false, why: 'It is gone.' })).toContain('The schedule "Look at the run" (Every hour) failed. It is gone.\nIt stays and is tried at its next time')
  expect(SCHEDULE_TEXTS.scheduleFailed({ ...about, once: true, why: 'It is gone.' })).toContain('not tried again')
  expect(SCHEDULE_TEXTS.scheduleEnded(about, { id: 'a', name: 'alpha' })).toBe('[Centralu] Notice: "alpha" (a) is gone, so your schedule "Look at the run" (Every hour) for it ended.')
})

it.each([
  [{ every: '0 9 * * *' }, /name a session, a project or a mini app's tool/],
  [{ sessionId: 'nobody', every: '0 9 * * *' }, /nobody/],
  [{ sessionId: 'a' }, /give at for one time or every/],
  [{ sessionId: 'a', at: '30m', every: '0 9 * * *' }, /one of the two/],
  [{ sessionId: 'a', at: 'soon' }, /not a time/],
  [{ sessionId: 'a', at: '2027-01-04 07:59' }, /is past: it is 2027-01-04 08:00/],
  [{ sessionId: 'a', every: '0 9 30 2 *' }, /no repeat with a next time/],
])('refuses %j from the window', (wanted, why) => {
  expect(() => w.schedules.save({ text: 'x', ...wanted }, undefined)).toThrow(why)
  expect(w.schedules.list()).toEqual([])
})
