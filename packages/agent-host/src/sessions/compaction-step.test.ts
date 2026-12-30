import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolName } from '@cc/protocol'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import type { HostMail } from '../mail/port.js'
import { addressOf as addr, wireHostMail } from './host-mail.test-helpers.js'

const SOON_AFTER_THE_STEP_MS = 10_000
const LONG_AFTER_THE_STEP_MS = 120_000

describe("the turn a compaction's next step opens in a child (#2164)", () => {
  let w: CrossWorld
  let m: HostMail
  const clock = { t: 0 }
  beforeEach(async () => {
    w = await crossWorld()
    clock.t = Date.now()
    m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
    m.delivery.start()
  })
  afterEach(async () => {
    m.delivery.stop()
    await w.dispose()
  })


  async function compacting() {
    const caller = await w.callerSession()
    const r = await w.mgr.children.start(caller, { task: 'fix it', tool: 'claude' })
    if (!r.ok || r.state !== 'working') throw new Error(JSON.stringify(r))
    const child = r.sessionId
    const h = w.adapters.get('claude')!.handles.get(child)!
    await w.until(() => h.sent.length > 0 && w.mgr.table.sessionInfo(child)?.state === 'working')
    h.event({ type: 'context_update', sessionId: child, used: 150_000, window: 200_000, exactness: 'exact' })
    await h.opts.centraluTools!.run('sessions', { action: 'compact', args: { then: 'Go on with step 3' } })
    h.answer('Compacting first.')
    await w.until(() => h.sent.includes('/compact'))
    return { caller, child, h }
  }

  it('takes no mail into the compact turn: the mail goes once that turn ends', async () => {
    const { caller, child, h } = await compacting()
    {
      h.acceptsAtOnce = true
      const sent = m.mailbox.send(addr(caller), { to: addr(child), text: 'also check the docs', needsReply: false })
      clock.t += 3_000
      await m.delivery.process(addr(child))
      expect(h.sent.join(' ')).not.toContain(sent.id)
      expect(w.store.mailbox.messages.recipient(sent.id, addr(child))?.deliveredAt).toBeNull()
      h.event({ type: 'compaction', sessionId: child, failed: false })
      h.event({ type: 'turn_complete', sessionId: child })
      await w.until(() => h.sent.join(' ').includes(sent.id) && w.store.mailbox.messages.recipient(sent.id, addr(child))?.deliveredAt != null)
    }
  })

  describe('when the session switches its tool (#2999)', () => {
    afterEach(() => void vi.useRealTimers())

    const storedStep = (id: string) => w.store.settings.appSetting(`compact_then:${id}`)

    async function stepWaits() {
      const { child, h } = await compacting()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      h.externalId = 'ext-1'
      h.event({ type: 'state_change', sessionId: child, state: 'working' })
      h.event({ type: 'compaction', sessionId: child, failed: false })
      h.event({ type: 'turn_complete', sessionId: child })
      expect(storedStep(child)).toContain('Go on with step 3')
      return { child, claude: w.adapters.get('claude')!, codex: w.adapters.get('codex')! }
    }

    it('is never sent to the new tool by itself', async () => {
      const { child, codex } = await stepWaits()
      await w.mgr.processes.switchTool(child, 'codex')
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_STEP_MS)
      expect(codex.handles.get(child)?.sent).toBeUndefined()
    })

    it("is not sent after the new tool's first turn, nor by the next host", async () => {
      const { child, codex } = await stepWaits()
      await w.mgr.processes.switchTool(child, 'codex')
      await w.mgr.inputs.send(child, 'Start here')
      codex.handles.get(child)!.answer('Done.')
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_STEP_MS)
      expect(codex.handles.get(child)!.sent).toEqual(['Start here'])
      expect(storedStep(child)).toBeNull()
    })

    async function neverReached(child: string, tool: ToolName = 'codex') {
      const adapter = w.adapters.get(tool)!
      await vi.advanceTimersByTimeAsync(0)
      await w.mgr.inputs.send(child, 'Start here')
      adapter.handles.get(child)!.answer('Done.')
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_STEP_MS)
      expect(adapter.handles.get(child)!.sent).toEqual(['Start here'])
      expect(w.store.settings.appSetting(`compact_notes:${child}`)).toBeNull()
      expect(w.events.filter((e) => e.type === 'notice' && e.sessionId === child && e.text.includes('next step'))).toEqual([])
    }

    async function stepWakes() {
      const { child, claude } = await stepWaits()
      claude.handles.get(child)!.event({ type: 'error', sessionId: child, error: { code: 'adapter_crashed', message: 'exited', retryable: true } })
      let up = () => {}
      const create = claude.createSession.bind(claude)
      claude.createSession = async (opts, emit) => {
        claude.createSession = create
        await new Promise<void>((resolve) => (up = resolve))
        return create(opts, emit)
      }
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_STEP_MS)
      const waking = w.mgr.processes.resuming.get(child)
      expect(waking).toBeDefined()
      await vi.waitFor(() => expect(claude.createSession).toBe(create))
      return { child, wake: () => (up(), waking) }
    }

    it('is not sent, nor told, when the switch comes while it wakes the old tool', async () => {
      const { child, wake } = await stepWakes()
      await w.mgr.processes.switchTool(child, 'codex')
      await wake()
      await neverReached(child)
    })

    it('is not sent, nor told, when the session is back on the old tool before that has started', async () => {
      const { child, wake } = await stepWakes()
      await w.mgr.processes.switchTool(child, 'codex')
      await w.mgr.processes.switchTool(child, 'claude')
      await wake()
      await neverReached(child, 'claude')
    })

    it("is not told when the switch comes after its turn opened and before the old tool took it", async () => {
      const { child, claude } = await stepWaits()
      const h = claude.handles.get(child)!
      await vi.advanceTimersByTimeAsync(SOON_AFTER_THE_STEP_MS)
      expect(h.receipts).toHaveLength(1)
      await w.mgr.processes.switchTool(child, 'codex')
      h.interrupt()
      await neverReached(child)
    })

    it("is not sent, nor told, when the switch comes while it waits for the old tool's process to end", async () => {
      const { child, claude } = await stepWaits()
      let ended = () => {}
      vi.spyOn(claude.handles.get(child)!, 'dispose').mockImplementationOnce(() => new Promise<void>((resolve) => (ended = resolve)))
      const restarted = w.mgr.processes.restartSession(child)
      await vi.advanceTimersByTimeAsync(LONG_AFTER_THE_STEP_MS)
      const switched = w.mgr.processes.switchTool(child, 'codex')
      await vi.advanceTimersByTimeAsync(0)
      ended()
      await Promise.all([restarted, switched])
      await neverReached(child)
    })
  })
})
