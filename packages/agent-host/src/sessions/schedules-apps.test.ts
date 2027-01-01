import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionInfo } from '@cc/protocol'
import { PROJECT_MINIAPPS, plantMiniapp, until } from '../miniapps/runtime/test-helpers.js'
import { brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'
import { PERSON } from '../kernel/address.js'
import { addressOf } from './host-mail.test-helpers.js'

let w: BrokerWorld
let maker: SessionInfo

beforeEach(async () => {
  w = await brokerWorld({ plantMiniapp, PROJECT_MINIAPPS }, { idleMs: 50 })
  w.plant('notes', { notices: true })
  w.rt.refresh()
  maker = (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude' })) as SessionInfo
})
afterEach(async () => {
  await w.dispose()
})

const status = () => w.rt.list().find((a) => a.appId === 'notes')?.status
const asleep = () => until(status, (s) => s === 'stopped')
const ref = () => ({ projectId: w.projectId, appId: 'notes' })
const tool = (name: string, args: Record<string, unknown>) => w.mgr.assistantSlot.runCentraluTool(maker.id, name, args)
const byAgent = async (toolName: string, input: Record<string, unknown> = {}) => {
  const r = await tool('miniapp', { action: 'call', args: { miniapp: 'notes', tool: toolName, input, every: '0 9 * * *' } })
  expect(r.isError, r.text).toBeFalsy()
  return w.mail.schedules.list()[0]!.id
}
const byPerson = (toolName: string) => w.mail.schedules.save({ text: 'Notes', projectId: w.projectId, appId: 'notes', tool: toolName, every: '0 9 * * *' }, undefined).id
const runOf = (id: string) => w.mail.schedules.list().find((s) => s.id === id)!.runs[0]!
const logged = (runId: string | undefined) => w.rt.runs(ref(), 50).find((r) => r.id === runId)

describe("a schedule of a mini app's tool on a real host", () => {
  it("wakes the mini app that sleeps, calls it as the maker's own call, and lets it sleep again", async () => {
    const id = await byAgent('model_only')
    await asleep()
    await w.mail.schedules.act(id, 'run')
    expect(logged(runOf(id).runId)).toMatchObject({ tool: 'model_only', status: 'ok', callerKind: 'session', callerSessionId: maker.id })
    await asleep()
  })

  it('calls it for the person as its screen does: no tool that is for agents only', async () => {
    const id = byPerson('whoami')
    await w.mail.schedules.act(id, 'run')
    expect(runOf(id).runId).toMatch(/^run_/)
    await expect(w.mail.schedules.act(byPerson('model_only'), 'run')).rejects.toThrow('model_only is not open to views')
  })

  it('fails with what the mini app says, in quotes', async () => {
    const id = await byAgent('fail')
    await expect(w.mail.schedules.act(id, 'run')).rejects.toThrow('The answer was: "the thing failed"')
    expect(runOf(id)).toMatchObject({ result: 'failed', why: 'The answer was: "the thing failed"' })
  })

  it.each([
    ['is turned off', async () => w.usedIn.setOff(ref(), true)],
    ['is in a project that is no longer trusted', () => w.rpc('projects.setTrusted', { projectId: w.projectId, trusted: false })],
    ['is gone', () => w.rpc('projects.delete', { projectId: w.projectId })],
  ])('calls nothing once the mini app %s', async (_, change) => {
    const [agent, person] = [await byAgent('whoami'), byPerson('whoami')]
    const before = w.rt.runs(ref(), 50).filter((r) => r.status === 'ok').length
    await change()
    w.rt.refresh()
    for (const id of [agent, person].filter((x) => w.mail.schedules.list().some((s) => s.id === x))) await expect(w.mail.schedules.act(id, 'run')).rejects.toThrow()
    expect(w.store.appRuns.listAppRuns(w.projectId, 'notes', 50).filter((r) => r.status === 'ok')).toHaveLength(before)
  })

  it('ends with the project of its mini app', async () => {
    byPerson('whoami')
    expect(w.mail.schedules.list()).toMatchObject([{ to: { kind: 'miniapp' } }])
    await w.rpc('projects.delete', { projectId: w.projectId })
    expect(w.mail.schedules.list()).toEqual([])
  })

  it('tells the person in the words their own screen of it has that it is turned off', async () => {
    const id = byPerson('whoami')
    w.usedIn.setOff(ref(), true)
    await expect(w.mail.schedules.act(id, 'run')).rejects.toThrow(/^The answer was: ".+ is turned off, so nothing ran\. Turn it on in Settings → Mini apps\."$/)
  })

  it("tells an agent why its mini app does not run, in an agent's words (#3631)", async () => {
    const id = await byAgent('whoami')
    w.usedIn.setOff(ref(), true)
    await expect(w.mail.schedules.act(id, 'run')).rejects.toThrow('The answer was: "notes is turned off on this computer, so nothing ran. Only the person can turn it on')
  })

  it('stops a call that still runs when its maker is gone', async () => {
    const run = w.mail.schedules.act(await byAgent('slow'), 'run')
    await until(() => w.rt.runs(ref(), 50).some((r) => r.tool === 'slow'), Boolean)
    await w.rpc('agents.deleteSession', { sessionId: maker.id })
    await expect(run).rejects.toThrow('The answer was: ')
    expect(w.rt.runs(ref(), 50).find((r) => r.tool === 'slow')?.status).toBe('cancelled')
  })

  it('refuses when it is made: a tool that is not there, arguments it does not take', async () => {
    const made = async (toolName: string, input = {}) => (await tool('miniapp', { action: 'call', args: { miniapp: 'notes', tool: toolName, input, at: '2h' } })).text
    expect(await made('nothing')).toMatch(/^Not scheduled: notes has no tool "nothing"\. Nothing ran\./)
    expect(await made('echo', { text: 7 })).toMatch(/^Not scheduled: Wrong arguments for echo/)
    expect(w.mail.schedules.list()).toEqual([])
  })

  it('is listed and ended by the mail tool, and ends with its maker', async () => {
    await byAgent('whoami')
    const id = await byAgent('model_only')
    expect((await tool('mail', { action: 'find', args: { scheduled: true } })).text).toContain('to the tool "whoami" of "App notes", Every day at 09:00')
    expect((await tool('mail', { action: 'handled', args: { mailId: id } })).text).toContain('it runs no more')
    expect(w.mail.schedules.list()).toHaveLength(1)
    await w.rpc('agents.deleteSession', { sessionId: maker.id })
    expect(w.mail.schedules.list()).toEqual([])
    expect(w.store.mailbox.messages.feedOf(PERSON, { limit: 5 }).filter((m) => m.sender === addressOf(maker.id))).toEqual([])
  })
})

it('gives the form the tools the person can start as they are, and starts the mini app only when its tools are not known', async () => {
  const names = async () => ((await w.rpc('miniapps.tools', ref())) as { tools: { name: string }[] }).tools.map((t) => t.name)
  const first = await names()
  expect(first).toContain('whoami')
  for (const not of ['model_only', 'app_only', 'echo', 'ask_broker']) expect(first).not.toContain(not)
  await asleep()
  expect(await names()).toEqual(first)
  expect(status()).toBe('stopped')
})
