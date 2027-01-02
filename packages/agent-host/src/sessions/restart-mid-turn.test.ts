import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HostMail } from '../mail/port.js'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { addressOf } from './host-mail.test-helpers.js'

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
  const parent = async () => (await w.mgr.starts.createSession({ projectId: w.caller.id, cwd: w.caller.path, tool: 'claude' })).id
  const named = (child: string) => {
    const h = handleOf(child)!
    h.externalId = `ext-${child}`
    h.event({ type: 'message_delta', sessionId: child, role: 'assistant', text: 'Reading the grammar…' })
    return child
  }
  const startedChild = async (s: string) => {
    expect(await w.mgr.children.start(s, { task: 'write the parser' })).toMatchObject({ ok: true })
    await w.until(() => childrenOf(s).length === 1 && !!handleOf(childrenOf(s)[0]!.id)?.sent.length)
    return named(childrenOf(s)[0]!.id)
  }
  const notices = (id: string) => w.store.mailbox.messages.feedOf(addressOf(id), { limit: 50 }).filter((x) => x.sender === 'centralu').map((x) => x.body)

  it.each([
    ['a restart', (w: CrossWorld, id: string) => w.mgr.processes.restartSession(id)],
    ['a tool switch', (w: CrossWorld, id: string) => w.mgr.processes.switchTool(id, 'codex')],
  ])('%s is no Stop: the task the child owed stays open, nothing says it was stopped, and it is reminded as at any rest', async (_, swap) => {
    const s = await parent()
    const child = await startedChild(s)
    expect(w.mgr.table.listSessions().find((x) => x.id === child)?.state).toBe('working')
    await swap(w, child)
    expect(w.mgr.table.listSessions().find((x) => x.id === child)?.state).toBe('idle')
    expect(w.store.mailbox.replies.owedBy(addressOf(child))).toHaveLength(1)
    expect(notices(s)).toEqual([])
    expect(w.store.settings.appSetting(`mail_stopped:${child}`)).toBeNull()
  })
})
