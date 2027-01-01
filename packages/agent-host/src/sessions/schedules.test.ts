import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardOrTurn } from '@cc/protocol'
import { eventually } from '../../../../tooling/test-timing.js'
import { PERSON } from '../kernel/address.js'
import { HOUR_MS, MINUTE_MS } from '../kernel/time-constants.js'
import { wireHostMail, addressOf } from './host-mail.test-helpers.js'
import { managerWorld, projectDirs } from './manager.test-helpers.js'

const dir = projectDirs()
let w: ReturnType<typeof managerWorld>
let clock: { t: number }
let m: ReturnType<typeof wireHostMail>
let project: string
let root: string

beforeEach(async () => {
  w = managerWorld()
  clock = { t: Date.now() }
  m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
  root = dir('cc-schedules-')
  project = (await w.mgr.projects.creation.addProject(root)).id
  await w.mgr.projects.registry.setProjectTrusted(project, true)
})
afterEach(async () => {
  m.delivery.stop()
  await w.mgr.tenure.disposeAll()
  w.store.close()
})

const session = async (name: string) => {
  const { id } = await w.mgr.starts.createSession({ projectId: project, cwd: root, tool: 'claude' })
  w.mgr.sessionSettings.rename(id, name)
  return id
}
const runs = () => m.schedules.list()[0]!.runs
const nextRun = async (n: number) => {
  clock.t += HOUR_MS
  m.schedules.sweep()
  await eventually(() => runs().filter((r) => r.result === 'sent' && r.mailId !== null).length === n)
  return runs()[0]!.sessionId!
}
const finish = (id: string) => {
  const ask = w.store.mailbox.messages.feedOf(addressOf(id), { limit: 5 }).find((x) => x.sender !== addressOf(id))!
  m.mailbox.reply(addressOf(id), { mailId: ask.id, kind: 'answer', text: 'done' })
  w.adapter.handleOf(id)!.finishTurn()
}
const asked = async (id: string, text: string) => eventually(() => w.adapter.handleOf(id)?.sent.join('\n').includes(text))
const atRest = async (id: string) => eventually(() => cardOrTurn(w.mgr.table.sessionInfo(id)!) === null)
const HOURLY = '0 * * * *'

describe('a schedule on a real host', () => {
  it("starts the person's session in the project, with the task as the person's ask, and archives the one before", async () => {
    m.schedules.save({ text: 'Look at the nightly build', projectId: project, every: HOURLY }, undefined)
    const first = await nextRun(1)
    await asked(first, 'Look at the nightly build')
    expect(w.mgr.table.sessionInfo(first)).toMatchObject({ name: 'Look at the nightly build', projectId: project })
    expect(w.mgr.table.sessionInfo(first)?.askedBy ?? w.mgr.table.sessionInfo(first)?.starred).toBeFalsy()
    finish(first)
    await atRest(first)
    const second = await nextRun(2)
    expect(second).not.toBe(first)
    expect(w.store.trash.isTrashed(first)).toBe(true)
    expect(w.mgr.table.sessionInfo(second)).toBeDefined()
  })

  it('leaves the session before when a question of its waits for the person', async () => {
    m.schedules.save({ text: 'Look', projectId: project, every: HOURLY }, undefined)
    const first = await nextRun(1)
    await asked(first, 'Look')
    m.mailbox.send(addressOf(first), { to: PERSON, text: 'Shall I merge it?', needsReply: true })
    finish(first)
    await atRest(first)
    await nextRun(2)
    expect(w.store.trash.isTrashed(first)).toBe(false)
    expect(w.mgr.archive.trash.archiveLosses(first)).toEqual(['A question it asked is not answered yet ("Shall I merge it?"); it leaves the Inbox.'])
  })

  it("starts an agent's session under it, and refuses one in a project that is no longer trusted", async () => {
    const maker = await session('Planner')
    m.hooks.mail!.schedules.add(maker, { to: { project: null }, text: 'Sweep the branches', needsReply: true, every: HOURLY })
    const first = await nextRun(1)
    expect(w.mgr.table.sessionInfo(first)).toMatchObject({ askedBy: maker, projectId: project })
    finish(first)
    await atRest(first)
    await w.mgr.projects.registry.setProjectTrusted(project, false)
    clock.t += HOUR_MS
    m.schedules.sweep()
    await eventually(() => runs()[0]!.result === 'failed')
  })

  it('says what ends before the session is archived, and ends it then', async () => {
    const maker = await session('Planner')
    m.hooks.mail!.schedules.add(maker, { to: 'self', text: 'Look again', needsReply: false, every: HOURLY })
    expect(w.mgr.archive.trash.archiveLosses(maker)).toEqual(['A schedule belongs to it ("Look again"); it ends.'])
    expect(await w.mgr.archive.trash.archiveIfAtRest(maker)).toMatchObject({ archived: false })
    await w.mgr.archive.trash.trashSession(maker)
    expect(m.schedules.list()).toEqual([])
  })

  it.each(['kept', 'goes', 'removed', 'reset'] as const)('goes over with a handoff (%s), told to both, and is not ended by archiving the one before', async (scope) => {
    const [from, to] = [await session('Planner'), await session('Heir')]
    m.hooks.mail!.schedules.add(from, { to: 'self', text: 'Look again', needsReply: false, every: HOURLY })
    const moved = w.mgr.handoffs.handoffChildren.moveChildren(from, to, scope)
    expect(moved).toMatchObject([{ schedule: true, name: 'Look again' }])
    await w.mgr.archive.trash.trashSession(from)
    expect(m.schedules.list()).toMatchObject([{ by: { sessionId: to }, to: { sessionId: to } }])
  })

  it('ends with its project', async () => {
    m.schedules.save({ text: 'Look', projectId: project, at: '30m' }, undefined)
    await w.mgr.projects.deletion.deleteProject(project)
    expect(m.schedules.list()).toEqual([])
    clock.t += 31 * MINUTE_MS
    m.schedules.sweep()
    expect(w.mgr.table.listSessions()).toEqual([])
  })
})
