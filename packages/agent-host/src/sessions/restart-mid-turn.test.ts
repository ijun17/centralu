import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostMail } from '../mail/port.js'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { addressOf } from './host-mail.test-helpers.js'

/**
 * A restart or a tool switch in the middle of a turn ends that turn (#839, item 1). The old process goes, and Claude's
 * dispose says nothing of the turn; the new process is stated `idle` by the host, which is not a turn's end that the
 * waits read. Before, a delegation on that turn never settled (it kept its place under the agent limit), its caller's
 * report waited for the next unrelated turn and reported that turn's answer as the delegated result. Now the stop goes through the stop
 * notice: a restart or a switch is the person's stop, so the task stays owed and its sender is told the child gets it when it runs again (W19, owner 12-06).
 */
describe('a turn its process took with it (#839)', () => {
  let w: CrossWorld
  let m: HostMail
  beforeEach(async () => {
    w = await crossWorld()
    m = w.mail
  })
  afterEach(async () => {
    m.delivery.stop()
    await w.dispose()
  })

  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id) ?? w.adapters.get('codex')!.handles.get(id)
  const childrenOf = (id: string) => w.mgr.table.listSessions().filter((s) => s.askedBy === id)
  const parent = async () => (await w.mgr.starts.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'ask' })).id
  /** The child's tool names its conversation, as a real one does on its first output, so a restart can resume it */
  const named = (child: string) => {
    const h = handleOf(child)!
    h.externalId = `ext-${child}`
    h.event({ type: 'message_delta', sessionId: child, role: 'assistant', text: 'Reading the grammar…' })
    return child
  }
  /** A start_agent whose child is mid-turn on the task mail */
  const startedChild = async (s: string) => {
    expect(await w.mgr.children.start(s, { task: 'write the parser' })).toMatchObject({ ok: true })
    await w.until(() => childrenOf(s).length === 1 && !!handleOf(childrenOf(s)[0]!.id)?.sent.length)
    return named(childrenOf(s)[0]!.id)
  }
  /** Centralu's notices in a session's mail */
  const notices = (id: string) => w.store.mailbox.messages.feedOf(addressOf(id), { limit: 50 }).filter((x) => x.sender === 'centralu').map((x) => x.body)

  it.each([
    ['a restart', (w: CrossWorld, id: string) => w.mgr.processes.restartSession(id)],
    ['a tool switch', (w: CrossWorld, id: string) => w.mgr.processes.switchTool(id, 'codex')],
  ])('%s leaves the task the child owed open, and its starter is told (W19)', async (_, swap) => {
    const s = await parent()
    const child = await startedChild(s)
    expect(w.mgr.table.listSessions().find((x) => x.id === child)?.state).toBe('working')
    await swap(w, child)
    await w.until(() => notices(s).some((t) => t.includes('before answering your') && t.includes('gets your mail when it runs again')))
    expect(w.store.mailbox.replies.owedBy(addressOf(child))).toHaveLength(1)
  })

})
