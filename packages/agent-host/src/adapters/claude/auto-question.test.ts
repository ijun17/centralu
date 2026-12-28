import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { fakeClaudeSdk, type QueryOptions } from './claude-sdk-fake.test-helpers.js'
import { answerOrCard } from '../approval-outcome.test-helpers.js'
import { servedTools } from '../../tools/runner.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const sdk = vi.hoisted(() => ({ options: null as null | QueryOptions }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  ...fakeClaudeSdk((options) => {
    sdk.options = options
  }),
  createSdkMcpServer: (cfg: { name: string }) => ({ type: 'sdk' as const, name: cfg.name, instance: {} }),
  tool: (name: string) => ({ name }),
}))

const { ClaudeAdapter } = await import('./index.js')

describe('AskUserQuestion in auto sessions (#171)', () => {
  it('question choices come up as a card, and the permission mode stays bypassPermissions', async () => {
    const events: NormalizedEvent[] = []
    const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 's1', cwd: '/x', permissionPreset: 'auto' }, (e) => events.push(e))
    expect(sdk.options?.permissionMode).toBe('bypassPermissions')
    expect(sdk.options?.canUseTool).toBeTypeOf('function')

    void sdk.options!.canUseTool!('AskUserQuestion', {
      questions: [{ question: 'Pick one', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] }],
    })
    expect(events.some((e) => e.type === 'question_request')).toBe(true)
    await handle.dispose()
  })

  it('denies every other request that reaches the callback, as old-style auto did — no card, no approval', async () => {
    const events: NormalizedEvent[] = []
    const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 's2', cwd: '/x', permissionPreset: 'auto' }, (e) => events.push(e))
    const asks = () => events.filter((e) => e.type === 'approval_request').length
    const r = await answerOrCard(() => sdk.options!.canUseTool!('Bash', { command: 'touch cc-auto-probe.txt' }), asks)
    expect(r).toMatchObject({ behavior: 'deny' })
    expect(events.some((e) => e.type === 'approval_request')).toBe(false)
    await handle.dispose()
  })
})

describe('input a connected MCP server asks for', () => {
  it.each(['ask', 'auto'] as const)('is declined and leaves a line that quotes it (%s)', async (permissionPreset) => {
    const events: NormalizedEvent[] = []
    const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 's5', cwd: '/x', permissionPreset }, (e) => events.push(e))
    const answer = await sdk.options!.onElicitation!({ serverName: 'notes', message: 'Which list?', mode: 'form' }, { signal: new AbortController().signal, requestId: 'e1' })
    expect(answer).toEqual({ action: 'decline' })
    expect(events.filter((e) => e.type === 'notice')).toMatchObject([{ from: 'Claude Code', label: 'asked for input for the MCP server "notes", refused', text: expect.stringContaining('Which list?') }])
    await handle.dispose()
  })
})

describe("Centralu's own tools in auto sessions (#382)", () => {
  it('are allowed when an ask rule sends them to the callback, as under the other presets; anything else is still denied', async () => {
    const events: NormalizedEvent[] = []
    const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession(
      { sessionId: 's3', cwd: '/x', permissionPreset: 'auto', centraluTools: { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) } },
      (e) => events.push(e),
    )
    expect((await sdk.options!.canUseTool!('mcp__centralu__sessions', {})).behavior).toBe('allow')
    expect((await sdk.options!.canUseTool!('mcp__centralu__pw__navigate', {})).behavior).toBe('deny')
    expect((await sdk.options!.canUseTool!('mcp__app-notes__write', {})).behavior).toBe('deny')
    expect(events.some((e) => e.type === 'approval_request')).toBe(false)
    await handle.dispose()
  })
})

describe('the auto refusal names why the CLI asked (#2134)', () => {
  it("carries a hook's reason, names a rule only when one matched, and says it does not know otherwise", async () => {
    const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 's4', cwd: '/x', permissionPreset: 'auto' }, () => {})
    const ask = async (cause: Record<string, unknown>) => {
      const r = await sdk.options!.canUseTool!('Bash', { command: 'echo probe123' }, cause)
      expect(r.behavior).toBe('deny')
      return (r as { message: string }).message
    }
    const hook = await ask({ decisionReason: 'probe hook reason: confirm first' })
    expect(hook).toContain('probe hook reason: confirm first')
    expect(hook).not.toContain('rule matched')
    const rule = await ask({ matchedAskRule: { source: 'userSettings', toolName: 'Bash', ruleContent: 'ssh:*' } })
    expect(rule).toContain('a settings "ask" rule matched (Bash(ssh:*) in userSettings)')
    expect(await ask({ decisionReason: 'The current permission mode requires approval for this tool' })).not.toContain('permission mode')
    expect(await ask({ decisionReason: { why: 'x' } })).toContain('the auto preset does not ask')
    expect((await ask({ decisionReason: 'y'.repeat(2_000) })).length).toBeLessThan(600)
    const none = await ask({})
    expect(none).toContain('the auto preset does not ask')
    expect(none).not.toContain('rule matched')
    await handle.dispose()
  })
})
