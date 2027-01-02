import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo, ToolName } from '@cc/protocol'
import { rpcError } from '../kernel/rpc-error.js'
import type { HostMail } from '../mail/port.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { managerWorld, projectDirs } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let w: ReturnType<typeof managerWorld>
let m: HostMail
let now = 0
const dir = projectDirs()

beforeEach(() => {
  w = managerWorld()
  now = 1_800_000_000_000
  m = wireHostMail(w.mgr, w.store, { now: () => now })
})
afterEach(() => {
  vi.useRealTimers()
  m.delivery.stop()
})

const create = async (tool: ToolName) => {
  const cwd = dir('cannot-start')
  const project = (await trustedProject(w.rpc, cwd)) as { id: string }
  return (await w.rpc('agents.createSession', { projectId: project.id, cwd, tool })) as SessionInfo
}
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
  await new Promise<void>((r) => setImmediate(r))
}
const minutes = async (n: number) => {
  for (let i = 0; i < n; i++) {
    now += 60_000
    await m.delivery.sweep()
    await settle()
  }
}
const minutesUntil = (check: () => boolean) =>
  eventually(async () => {
    await minutes(1)
    return check()
  })
const given = (id: string) => w.codexAdapter.handleOf(id)?.sent.join('\n') ?? ''

async function asked() {
  const [asker, worker] = [await create('claude'), await create('codex')]
  const ask = () => m.mailbox.send(addressOf(asker.id), { to: addressOf(worker.id), text: 'How many tests?', needsReply: true }).id
  const heard = () => mailReader(w.store).to(addressOf(asker.id)).map((x) => x.message.body)
  const settled = (id: string) => mailReader(w.store).row(id, addressOf(worker.id))?.settled
  const notice = (id: string, reason: string) =>
    `[Centralu] Notice: "New session" (${worker.id.slice(0, 8)}) cannot start, so your ${id} "How many tests?" is not answered. The reason: "${reason}". It still owes you the reply, and gets your mail once it can start again. If you no longer need it: mail(action="handled", args={mailId: "${id}"}).`
  const failed = (id: string) => mailReader(w.store).row(id, addressOf(worker.id))?.lastError != null
  const answer = (mailId: string) => w.mgr.assistantSlot.runCentraluTool(worker.id, 'mail', { action: 'reply', args: { mailId, kind: 'answer', text: 'Four' } })
  return { worker, ask, heard, settled, notice, failed, answer }
}

describe('an ask to a session that cannot start (#3649)', () => {
  it('not read yet: the asker is told once, from the second failed start on, and the ask is given and answered when the agent is back', async () => {
    const { worker, ask, heard, settled, notice, failed, answer } = await asked()
    await w.mgr.processes.sleepSession(worker.id)
    w.adapters.delete('codex')
    const id = ask()
    await minutes(1)
    await eventually(() => failed(id))
    expect(mailReader(w.store).row(id, addressOf(worker.id))?.attempts).toBe(1)
    expect(heard()).toEqual([])
    await minutesUntil(() => heard().length > 0)
    await minutes(10)
    expect(heard()).toEqual([notice(id, 'codex is not on this computer, so this conversation cannot go on here. You can read it, or hand it off')])
    expect(settled(id)).toBeNull()
    w.adapters.set('codex', w.codexAdapter)
    await minutesUntil(() => given(worker.id).includes(id))
    expect((await answer(id)).text).toMatch(/^Answered /)
    expect(settled(id)).toBe('answered')
  })

  it('read before: the asker is told once, by the first reminder that cannot start it, and the reminder is given when the agent is back', async () => {
    const { worker, ask, heard, settled, notice } = await asked()
    const id = ask()
    await minutesUntil(() => given(worker.id).includes(id))
    w.codexAdapter.handleOf(worker.id)?.finishTurn()
    await settle()
    await w.mgr.processes.sleepSession(worker.id)
    w.codexAdapter.failCreate = rpcError('Codex is not installed.', 'tool_not_installed')
    await minutesUntil(() => heard().length > 0)
    await minutes(20)
    expect(heard()).toEqual([notice(id, 'Codex is not installed')])
    expect(settled(id)).toBeNull()
    w.codexAdapter.failCreate = null
    await minutesUntil(() => given(worker.id).includes('You rested without answering'))
  })

  it('told of a start that failed for a while, the asker still hears of a Stop later', async () => {
    const { worker, ask, heard } = await asked()
    const id = ask()
    await minutesUntil(() => given(worker.id).includes(id))
    w.codexAdapter.handleOf(worker.id)?.finishTurn()
    await settle()
    await w.mgr.processes.sleepSession(worker.id)
    w.codexAdapter.failCreate = 'it took too long'
    await minutesUntil(() => heard().length > 0)
    w.codexAdapter.failCreate = null
    await minutesUntil(() => w.mgr.table.isLive(worker.id))
    await w.mgr.inputs.send(worker.id, 'go on')
    vi.useFakeTimers({ toFake: ['Date'], now })
    w.mgr.inputs.interrupt(worker.id)
    w.codexAdapter.handleOf(worker.id)?.emitEvent({ type: 'state_change', sessionId: worker.id, state: 'waiting_input', reason: 'interrupted' })
    await settle()
    expect(heard()).toHaveLength(2)
    expect(heard()).toEqual(expect.arrayContaining([expect.stringContaining('cannot start'), expect.stringContaining(`was stopped (the person stopped it) before answering your ${id}`)]))
  })

  const calledBack = async (during: (id: string) => Promise<unknown>) => {
    const { worker, ask, heard, failed } = await asked()
    await w.mgr.processes.sleepSession(worker.id)
    w.codexAdapter.failCreate = 'busy'
    const id = ask()
    await minutes(1)
    await eventually(() => failed(id))
    w.codexAdapter.failCreate = null
    w.codexAdapter.hangCreate = true
    w.codexAdapter.resolveLate = null
    now += 60_000
    const trying = m.delivery.sweep()
    const release = await eventually(() => w.codexAdapter.resolveLate)
    const calling = during(worker.id)
    w.codexAdapter.hangCreate = false
    release?.()
    await Promise.all([trying, calling])
    await settle()
    return { id, heard }
  }

  it('a start that Centralu calls back itself is not told, for another agent or the archive; the next one that fails is', async () => {
    const switched = await calledBack((worker) => w.mgr.processes.switchTool(worker, 'claude'))
    expect(switched.heard()).toEqual([])
    w.adapter.failCreate = 'no agent'
    await minutesUntil(() => switched.heard().length > 0)
    expect(switched.heard()).toEqual([expect.stringContaining(`cannot start, so your ${switched.id} "How many tests?" is not answered. The reason: "no agent".`)])
    w.adapter.failCreate = null

    const archived = await calledBack((worker) => w.mgr.archive.trash.trashSession(worker))
    expect(archived.heard()).toEqual([expect.stringContaining(`stopped (it was archived) without answering your ${archived.id}`)])
  })
})
