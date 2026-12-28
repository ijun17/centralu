import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { fakeClaudeSdk, type CanUseTool } from './claude-sdk-fake.test-helpers.js'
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
  const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId, cwd: '/x' }, (e) => events.push(e))
  const ids = () => events.flatMap((e) => (e.type === 'question_request' ? [e.requestId] : []))
  return { handle, canUseTool: sdk.canUseTool!, ids }
}

describe('Claude request ids across a process swap (#683 review)', () => {
  it("the old process's first question does not answer the new process's first question", async () => {
    const ask = { questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }] }
    const old = await processOf('s1')
    void old.canUseTool('AskUserQuestion', ask)
    const [oldId] = old.ids()
    await old.handle.dispose()

    const next = await processOf('s1')
    void next.canUseTool('AskUserQuestion', ask)
    const [newId] = next.ids()

    expect(oldId).toMatch(/^q-\w+-1$/)
    expect(newId).not.toBe(oldId)
    expect(next.handle.answerQuestion!(oldId!, [{ question: 'Which?', answers: ['A'] }])).toBe(false)
    expect(next.handle.answerQuestion!(newId!, [{ question: 'Which?', answers: ['A'] }])).toBe(true)
    await next.handle.dispose()
  })
})
