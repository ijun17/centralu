import { afterEach, describe, expect, it } from 'vitest'
import { errorMessage, type SessionInfo } from '@cc/protocol'
import { PROJECT_MINIAPPS, plantMiniapp } from '../miniapps/runtime/test-helpers.js'
import { brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'

let w: BrokerWorld | null = null

afterEach(async () => {
  await w?.dispose()
  w = null
})

async function session(world: BrokerWorld, tool: 'claude' | 'codex' = 'claude'): Promise<SessionInfo> {
  return (await world.rpc('agents.createSession', { projectId: world.projectId, cwd: world.repo, tool })) as SessionInfo
}

function writeRow(world: BrokerWorld, sessionId: string, outcomes: string[]): void {
  try {
    world.store.sessions.setTouchedPaths(sessionId, [])
    outcomes.push('written')
  } catch (e) {
    outcomes.push(`failed: ${errorMessage(e)}`)
  }
}

describe('the broker world and the fake agent\'s timers (#1354)', () => {
  it('an answer still to come when the world is disposed lands while the store is open', async () => {
    const world = (w = await brokerWorld({ plantMiniapp, PROJECT_MINIAPPS }))
    world.claude.answerDelayMs = 300
    const s = await session(world)
    const outcomes: string[] = []
    world.claude.onSend = (h) => writeRow(world, h.sessionId, outcomes)
    await world.rpc('agents.send', { sessionId: s.id, text: 'hello' })
    expect(world.claude.handles.get(s.id)!.sent).toEqual(['hello'])

    await world.dispose()
    w = null

    expect(outcomes).toEqual(['written'])
  })

  it('an answer that starts another agent\'s answer is waited for too', async () => {
    const world = (w = await brokerWorld({ plantMiniapp, PROJECT_MINIAPPS }))
    world.claude.answerDelayMs = 100
    world.codex.answerDelayMs = 100
    const first = await session(world, 'claude')
    const second = await session(world, 'codex')
    const outcomes: string[] = []
    world.codex.onSend = (h) => writeRow(world, h.sessionId, outcomes)
    world.claude.onSend = () => world.codex.handles.get(second.id)!.send('relayed')
    await world.rpc('agents.send', { sessionId: first.id, text: 'hello' })

    await world.dispose()
    w = null

    expect(outcomes).toEqual(['written'])
  })

  it('a send after the world was disposed fails by name instead of reaching a closed store', async () => {
    const world = (w = await brokerWorld({ plantMiniapp, PROJECT_MINIAPPS }))
    const s = await session(world)
    const handle = world.claude.handles.get(s.id)!
    await world.dispose()
    w = null

    expect(() => handle.send('too late')).toThrow(/asked for after its world was disposed/)
  })
})
