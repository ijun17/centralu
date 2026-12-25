import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import type { NormalizedEvent } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import type { TestHost } from '../test-host.js'
import type { FakeAdapter } from './manager.test-helpers.js'
import { wireHostMail } from './host-mail.test-helpers.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import type { createRpcHandler } from '../rpc.js'

let adapter: FakeAdapter
let mgr: TestHost
let store: Store
let rpc: ReturnType<typeof createRpcHandler>
let events: NormalizedEvent[]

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
    wireHostMail(mgr, store)
    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude', initialPrompt: 'start here, from the note' })
    expect(adapter.last!.sent).toEqual(['[Centralu] Notice: start here, from the note'])
    expect(adapter.last!.origins).toEqual([{ kind: 'channel', server: 'centralu' }])
  })

  it("a person's message with a line of Centralu's in front of it (the Assistant's one-time root apps notice): their words go beside it (#3141)", async () => {
    const s = await session()
    const apps = (mgr as unknown as { apps: { rootAppsNotice(id: string): string | null } }).apps
    const notice = vi.spyOn(apps, 'rootAppsNotice').mockReturnValueOnce('Your root mini apps are gone.')
    await rpc('agents.send', { sessionId: s.id, text: 'hello' })
    await rpc('agents.send', { sessionId: s.id, text: 'hello again' })
    expect(notice).toHaveBeenCalled()
    expect(adapter.last!.sent).toEqual(['[Centralu] Notice: Your root mini apps are gone.\n\nhello', 'hello again'])
    expect(adapter.last!.origins).toEqual([undefined, human])
    expect(adapter.last!.words).toEqual(['hello', undefined])
  })

  it('a send with no flag: a Centralu frame the host sends on the person\'s click', async () => {
    const s = await session()
    await mgr.inputs.send(s.id, '[Centralu] A frame')
    expect(adapter.last!.origins).toEqual([undefined])
    expect(adapter.last!.words).toEqual([undefined])
  })

  it('an inline app view\'s message', async () => {
    const s = await session()
    const app = { appId: 'project-board', projectId: null, name: 'Project board' }
    await mgr.inputs.sendFromApp(s.id, 'from the view', app)
    expect(adapter.last!.sent).toHaveLength(1)
    expect(adapter.last!.origins).toEqual([undefined])
    expect(events.some((e) => e.type === 'user_message')).toBe(true)
  })
})
