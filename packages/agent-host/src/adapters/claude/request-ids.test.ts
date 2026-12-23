import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { fakeClaudeSdk, type CanUseTool } from './claude-sdk-fake.test-helpers.js'
import { settledNow } from '../approval-outcome.test-helpers.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const sdk = vi.hoisted(() => ({ canUseTool: null as CanUseTool | null }))

vi.mock('@anthropic-ai/claude-agent-sdk', () =>
  fakeClaudeSdk((options) => {
    sdk.canUseTool = options.canUseTool ?? null
  }),
)

const { ClaudeAdapter } = await import('./index.js')

async function processOf(sessionId: string) {
  const events: NormalizedEvent[] = []
  const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId, cwd: '/x', permissionPreset: 'ask' }, (e) => events.push(e))
  const ids = () => events.flatMap((e) => (e.type === 'approval_request' || e.type === 'question_request' ? [e.requestId] : []))
  return { handle, canUseTool: sdk.canUseTool!, ids }
}

describe('Claude request ids across a process swap (#683 review)', () => {
  it("the old process's first request id does not answer the new process's first request", async () => {
    const old = await processOf('s1')
    void old.canUseTool('Bash', { command: 'ls' })
    const [oldId] = old.ids()
    await old.handle.dispose()

    const next = await processOf('s1')
    const asked = next.canUseTool('Bash', { command: 'rm -rf build' })
    const [newId] = next.ids()

    expect(newId).not.toBe(oldId)
    expect(next.handle.respondApproval(oldId!, 'allow')).toBe(false)
    expect(await settledNow(asked)).toBe('still asking')
    await next.handle.dispose()
  })

  it('question ids are tagged the same way', async () => {
    const a = await processOf('s1')
    void a.canUseTool('AskUserQuestion', { questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] })
    const b = await processOf('s1')
    void b.canUseTool('AskUserQuestion', { questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] })
    expect(a.ids()[0]).toMatch(/^q-\w+-1$/)
    expect(b.ids()[0]).not.toBe(a.ids()[0])
    await a.handle.dispose()
    await b.handle.dispose()
  })
})
