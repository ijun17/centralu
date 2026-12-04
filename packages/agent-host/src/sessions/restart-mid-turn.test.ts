import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostMail } from '../mail/host-mail.js'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { wireHostMail } from './host-mail.test-helpers.js'

/**
 * A restart or a tool switch in the middle of a turn ends that turn (#839, item 1). The old process goes, and Claude's
 * dispose says nothing of the turn; the new process is stated `idle` by the host, which is not a turn's end that the
 * waits read. Before, a delegation on that turn never settled (it kept its place under the agent limit), its caller's
 * report waited for the next unrelated turn and reported that turn's answer as the delegated result. Now the stop goes through the stop
 * notice (docs/plans/mailbox.md §10.6.3): the task is released and its sender told it went unanswered.
 */
describe('a turn its process took with it (#839)', () => {
  let w: CrossWorld
  let m: HostMail
  beforeEach(async () => {
    w = await crossWorld()
    w.store.permissions.setProjectConsent(w.caller.id, w.caller.id, 'agents')
    m = wireHostMail(w.mgr, w.store)
  })
  afterEach(async () => {
    m.delivery.stop()
    await w.dispose()
  })

  const handleOf = (id: string) => w.adapters.get('claude')!.handles.get(id) ?? w.adapters.get('codex')!.handles.get(id)
  const childrenOf = (id: string) => w.mgr.listSessions().filter((s) => s.askedBy === id)
  const parent = async () => (await w.mgr.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude', permissionPreset: 'normal' })).id
  /** The child's tool names its conversation, as a real one does on its first output, so a restart can resume it */
  const named = (child: string) => {
    const h = handleOf(child)!
    h.externalId = `ext-${child}`
    h.event({ type: 'message_delta', sessionId: child, role: 'assistant', text: 'Reading the grammar…' })
    return child
  }
  /** A waited start_agent whose child is mid-turn */
  const waitedChild = async (s: string) => {
    const call = w.mgr.startAgent(s, { task: 'write the parser' })
    await w.until(() => childrenOf(s).length === 1 && !!handleOf(childrenOf(s)[0]!.id)?.sent.length)
    return { call, child: named(childrenOf(s)[0]!.id) }
  }

  it.each([
    ['a restart', (w: CrossWorld, id: string) => w.mgr.processes.restartSession(id)],
    ['a tool switch', (w: CrossWorld, id: string) => w.mgr.processes.switchTool(id, 'codex')],
  ])('%s settles a waited start_agent as stopped', async (_, swap) => {
    const s = await parent()
    const { call, child } = await waitedChild(s)
    expect(w.mgr.listSessions().find((x) => x.id === child)?.state).toBe('working')
    await swap(w, child)
    const r = await call
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain('stopped before it finished')
  })

})
