import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { settle, turn } from './turn.test-helpers.js'

const AT = '2026-12-29T00:22:26Z'
const live = (events: readonly NormalizedEvent[]) => events.flatMap((e) => (e.type === 'background_tasks' ? [e] : [])).at(-1)?.live
const notices = (events: readonly NormalizedEvent[]) => events.flatMap((e) => (e.type === 'notice' ? [e.text] : []))

async function working(...kids: string[]) {
  const t = await turn()
  for (const kid of kids) {
    t.launch(`call-${kid}`, `do ${kid}`, kid)
    t.asked(kid, `do ${kid}`)
    t.result(`call-${kid}`, 'completed', kid)
  }
  await settle()
  return t
}

describe("Grok's background work", () => {
  it('is listed whole: commands, monitors, sub-agents and schedules, each with what a Stop does to it', async () => {
    const t = await working('kid')
    t.commands({ task_id: 'c', description: 'Dev server' }, { task_id: 'n', description: null }, { task_id: 'm', kind: 'monitor', description: 'CI' })
    t.tell('scheduled_task_created', { task_id: 's', prompt: 'look', human_schedule: 'every 1 hour' }, 'ses', '_x.ai/scheduled_task_created')
    await settle()
    expect(live(t.events)).toEqual([
      { id: 'kid', kind: 'agent', description: 'kid', parentCallId: 'call-kid', stopsWithTurn: true, stoppable: true, status: 'running' },
      { id: 'c', kind: 'shell', description: 'Dev server', stopsWithTurn: false, stoppable: true, status: 'running' },
      { id: 'n', kind: 'shell', description: 'npm run dev', stopsWithTurn: false, stoppable: true, status: 'running' },
      { id: 'm', kind: 'mcp', description: 'CI', stopsWithTurn: false, stoppable: true, status: 'running' },
      { id: 's', kind: 'other', description: 'Scheduled prompt, every 1 hour', stoppable: false, timer: true, status: 'running' },
    ])
    t.commands({ task_id: 'c', description: 'Dev server' }, { task_id: 'later', description: 'later' })
    expect(await t.rows()).toEqual(['agent kid', 'shell Dev server', 'shell npm run dev', 'mcp CI', 'other Scheduled prompt, every 1 hour', 'shell later'])
    t.tell('scheduled_task_deleted', { task_id: 's' }, 'ses', '_x.ai/scheduled_task_deleted')
    expect(await t.rows()).not.toContain('other Scheduled prompt, every 1 hour')
  })

  it('stays through the end of the turn, and says once how each ended', async () => {
    const t = await turn()
    const ids = ['done', 'bad', 'killed', 'new word']
    t.commands(...ids.map((id) => ({ task_id: id, description: id })), { task_id: 'on', description: 'on', status: 'paused' })
    await t.over()
    expect(await t.rows()).toHaveLength(5)
    const gone = [{ status: 'completed' }, { status: 'failed' }, { status: 'failed', signal: 'killed' }, { status: 'evicted' }].map((e, i) => ({ task_id: ids[i], ended_at: AT, ...e }))
    for (let i = 0; i < 2; i++) t.commands(...gone, { task_id: 'on', description: 'on', status: 'paused' })
    expect(await t.rows()).toEqual(['shell on'])
    expect(t.ended()).toEqual(['done completed', 'bad failed', 'killed stopped', 'new word stopped'])
    expect(notices(t.events)).toEqual(['Background shell "bad" failed', 'Background shell "killed" stopped', 'Background shell "new word" stopped'])
  })

  it('is not taken from another conversation, nor from what Grok repeats when one is opened again', async () => {
    const t = await turn()
    t.commands({ task_id: 'own', description: 'own' })
    const tasks = [{ task_id: 'c', kind: 'bash', status: 'running', command: 'x' }]
    t.tell('background_tasks', { tasks }, 'kid')
    t.tell('background_tasks', { tasks }, 'ses', '_x.ai/session/update')
    expect(await t.rows()).toEqual(['shell own'])
  })

  it('ends with the process, whether the session is closed or Grok crashes', async () => {
    for (const how of ['close', 'crash']) {
      const t = await working('kid')
      t.commands({ task_id: 'c', description: 'Dev server' })
      await t.over()
      if (how === 'close') await t.session.dispose()
      else t.peer.exit(1)
      expect(await t.rows(), how).toEqual([])
      expect(t.ended(), how).toEqual(['kid stopped', 'Dev server stopped'])
      expect(t.cards(), how).toEqual(['call-kid failed: Ended with the session process'])
      expect(notices(t.events), how).toEqual(['Background shell "Dev server" stopped: Ended with the session process'])
    }
  })
})

describe('the card of a Grok sub-agent in the background', () => {
  it('stays open after the turn until the sub-agent reports, and then holds the report', async () => {
    const t = await working('kid')
    await t.over()
    expect(await t.rows()).toEqual(['agent kid'])
    expect(t.cards()).toEqual([])
    expect(t.events).toContainEqual({ type: 'tool_output_delta', sessionId: 's', callId: 'call-kid', text: 'Running in the background\n' })
    t.ends('kid')
    expect(await t.rows()).toEqual([])
    expect(t.cards()).toEqual(['call-kid ok: its report'])
    expect(t.ended()).toEqual(['kid completed'])
  })

  it('says why it failed, without a notice beside it', async () => {
    const t = await working('kid')
    t.ends('kid', { status: 'failed', error: 'no credit' })
    await settle()
    expect(t.cards()).toEqual(['call-kid failed: no credit'])
    expect(notices(t.events)).toEqual([])
  })

  it('is closed at once for one Grok refused to start, whose end comes before the answer to its call', async () => {
    const t = await turn()
    t.launch('one', 'p', 'more')
    t.ends('never', { status: 'failed', error: 'Cannot resume' })
    t.result('one', 'completed', 'never')
    expect(await t.rows()).toEqual([])
    expect(t.cards()).toEqual(['one failed: Cannot resume'])
  })

  it('is never closed by an end that came in an earlier turn', async () => {
    const t = await turn()
    t.ends('scheduled-run')
    await t.over()
    t.session.send('next')
    await settle()
    t.launch('one', 'p', 'kid')
    t.result('one', 'completed', 'scheduled-run')
    expect(await t.rows()).toEqual(['agent kid'])
  })

  it('is listed only once the turn no longer waits for the sub-agent', async () => {
    const t = await turn()
    t.launch('one', 'p', 'kid')
    t.asked('kid', 'p')
    expect(await t.rows()).toEqual([])
    t.ends('kid')
    t.update('ses', 'tool_call_update', { toolCallId: 'one', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'the answer\nsubagent_id: kid' } }] })
    expect(await t.rows()).toEqual([])
    expect(t.cards()).toEqual(['one ok: the answer\nsubagent_id: kid'])
    t.launch('two', 'q', 'moved on')
    t.asked('slow', 'q')
    t.result('two', 'completed', 'slow')
    expect(await t.rows()).toEqual(['agent moved on'])
  })
})

describe('Stop on one row', () => {
  const asked = (t: Awaited<ReturnType<typeof turn>>) => t.peer.received.flatMap((m) => (m.method === '_x.ai/task/kill' || m.method === '_x.ai/subagent/cancel' ? [[m.method, m.params]] : []))

  it('ends that sub-agent and leaves the other its card and its steps', async () => {
    const t = await working('a', 'b')
    const stopped = t.session.stopBackgroundTask!('a')
    await settle()
    expect(asked(t)).toEqual([['_x.ai/subagent/cancel', { sessionId: 'ses', subagentId: 'a' }]])
    t.ends('a', { status: 'cancelled', error: 'Subagent was cancelled' })
    t.peer.release('_x.ai/subagent/cancel', { result: { result: { cancelled: true } } })
    await stopped
    t.runs('b', 'ls')
    expect(await t.rows()).toEqual(['agent b'])
    expect(t.cards()).toEqual(['call-a failed: Subagent was cancelled'])
    expect(await t.steps()).toEqual(['call-b runs ls'])
    t.ends('b')
    await settle()
    expect(t.ended()).toEqual(['a stopped', 'b completed'])
  })

  it('says so when Grok refuses it', async () => {
    const t = await turn()
    t.commands({ task_id: 'c' })
    await settle()
    const stopped = t.session.stopBackgroundTask!('c')
    await settle()
    t.peer.release('_x.ai/task/kill', { error: { code: -32603, message: 'no such session' } })
    await expect(stopped).rejects.toThrow('no such session')
  })

  it('is no error for a command that ends in the same moment, and asks nothing once its row is gone', async () => {
    const t = await turn()
    t.commands({ task_id: 'c', description: 'build' })
    await settle()
    const stopped = t.session.stopBackgroundTask!('c')
    t.commands({ task_id: 'c', description: 'build', status: 'completed', ended_at: AT })
    await settle()
    t.peer.release('_x.ai/task/kill', { result: { result: { taskId: 'c', outcome: 'already_exited' } } })
    await stopped
    await t.session.stopBackgroundTask!('c')
    expect(asked(t)).toEqual([['_x.ai/task/kill', { sessionId: 'ses', taskId: 'c' }]])
    expect(t.ended()).toEqual(['build completed'])
  })
})
