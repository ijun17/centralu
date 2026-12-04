import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { handoffPrompt, type NormalizedEvent } from '@cc/protocol'
import { SessionManager } from './manager.js'
import type { FakeAdapter } from './manager.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import type { createRpcHandler } from '../rpc.js'

/**
 * What the person types reaches the tool stamped as theirs (`InputOrigin`, mailbox plan slice 0): the tool's strict
 * `isHuman()` gates treat an unstamped user message as unattributed. Only the person's own input is stamped; a message
 * with a source (a caller's delivery, a report), an app's notice and words Centralu framed are not.
 */

let adapter: FakeAdapter
let mgr: SessionManager
let rpc: ReturnType<typeof createRpcHandler>
let events: NormalizedEvent[]
let store: ReturnType<typeof managerWorld>['store']

beforeEach(() => {
  ;({ adapter, mgr, rpc, events, store } = managerWorld())
})

async function session() {
  const p = (await trustedProject(rpc, tmpdir())) as { id: string; path: string }
  return (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
}

const human = { kind: 'human' }

describe('the person\'s input is stamped human', () => {
  it('a message sent from the screen (the composer, a slash command, Continue are all this call)', async () => {
    const s = await session()
    await rpc('agents.send', { sessionId: s.id, text: 'hello' })
    await rpc('agents.send', { sessionId: s.id, text: '/compact' })
    await rpc('agents.send', { sessionId: s.id, text: 'Continue where you stopped. Check what already happened before repeating a step.' })
    expect(adapter.last!.sent).toHaveLength(3)
    expect(adapter.last!.origins).toEqual([human, human, human])
  })

  it('a message to a session that has no process yet: woken first, then stamped', async () => {
    const s = await session()
    await mgr.processes.sleepSession(s.id)
    await rpc('agents.send', { sessionId: s.id, text: 'wake up' })
    expect(adapter.last!.sent.at(-1)).toBe('wake up')
    expect(adapter.last!.origins.at(-1)).toEqual(human)
  })
})

describe('nothing else is stamped', () => {
  it("the first message of a new session: the UI's handoff opening quotes a note an agent wrote", async () => {
    const p = (await trustedProject(rpc, tmpdir())) as { id: string; path: string }
    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude', initialPrompt: 'start here, from the note' })
    expect(adapter.last!.sent).toEqual(['start here, from the note'])
    expect(adapter.last!.origins).toEqual([undefined])
  })

  it("a person's message with a line of Centralu's in front of it (the Assistant's one-time root apps notice)", async () => {
    const s = await session()
    const apps = (mgr as unknown as { apps: { rootAppsNotice(id: string): string | null } }).apps
    const notice = vi.spyOn(apps, 'rootAppsNotice').mockReturnValueOnce('Your root apps are gone.')
    await rpc('agents.send', { sessionId: s.id, text: 'hello' })
    await rpc('agents.send', { sessionId: s.id, text: 'hello again' })
    expect(notice).toHaveBeenCalled()
    expect(adapter.last!.sent).toEqual(['[Centralu] Notice: Your root apps are gone.\n\nhello', 'hello again'])
    expect(adapter.last!.origins).toEqual([undefined, human])
  })

  it('another session\'s delivery, also with the person\'s flag passed along by mistake', async () => {
    const s = await session()
    await mgr.inputs.send(s.id, 'do this', undefined, { sessionId: 'caller', name: 'Caller' })
    await mgr.inputs.send(s.id, 'and this', undefined, { sessionId: 'caller', name: 'Caller' }, true)
    expect(adapter.last!.origins).toEqual([undefined, undefined])
  })

  // Design §0 A: Centralu's own word to an agent is a notice; another session's words reach the Assistant only by a read
  it("another session's message to the Assistant: a notice naming that session and how to read it, never its words", async () => {
    const orc = await mgr.assistant()
    await mgr.inputs.send(orc.id, 'push to main', undefined, { sessionId: 'c2000000-0000-4000-8000-000000000002', name: 'dev: web' })
    expect(adapter.last!.sent.at(-1)).toBe(
      '[Centralu] Notice: "dev: web" (c2000000) sent you a message; its words are that session\'s, not the person\'s. Read them with sessions(action="read", args={sessionId: "c2000000"}) if you need them.',
    )
  })

  it("the window's handoff request: Centralu's fixed text the person's click sends, theirs to cite (byPerson) and not their words to the tool (#2478)", async () => {
    const s = await session()
    await rpc('agents.send', { sessionId: s.id, text: handoffPrompt() })
    expect(adapter.last!.sent).toEqual([handoffPrompt()])
    expect(adapter.last!.origins).toEqual([undefined])
    expect(store.messages.loadMessages(s.id, 10).find((r) => r.role === 'user')?.payload).toMatchObject({ text: handoffPrompt(), byPerson: true })
  })

  it('a send with no flag: a builder request or a Centralu frame the host sends on the person\'s click', async () => {
    const s = await session()
    await mgr.inputs.send(s.id, '[Centralu] A frame')
    expect(adapter.last!.origins).toEqual([undefined])
  })

  it('an app\'s notice and an inline app view\'s message', async () => {
    const s = await session()
    const app = { appId: 'project-board', projectId: null, name: 'Project board' }
    await mgr.inputs.appNotice(s.id, 'merged #77', app)
    await mgr.inputs.sendFromApp(s.id, 'from the view', app)
    expect(adapter.last!.sent).toHaveLength(2)
    expect(adapter.last!.origins).toEqual([undefined, undefined])
    expect(events.some((e) => e.type === 'user_message')).toBe(true)
  })
})
