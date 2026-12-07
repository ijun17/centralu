import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { fakeClaudeSdk, type QueryOptions } from './claude-sdk-fake.test-helpers.js'
import { answerOrCard } from '../approval-outcome.test-helpers.js'
import { servedTools } from '../../tools/runner.js'

/**
 * Choice cards for auto sessions (#171). Auto did not pass a `canUseTool` callback, so when the
 * model asked via AskUserQuestion no choice card appeared. This checks that the callback is now
 * passed, that it only accepts question choices, and that everything else (a request caught by
 * an `ask` rule in the settings file) is still denied the way old-style auto denied it — measured
 * by `scripts/probe-auto-callback.mts`, a probe since removed and kept in git history. The SDK is swapped for a fake and the options the adapter
 * passed are inspected directly.
 */
const sdk = vi.hoisted(() => ({ options: null as null | QueryOptions }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  ...fakeClaudeSdk((options) => {
    sdk.options = options
  }),
  // Centralu's own in-process server, for the session that is given it (#382) — only its slot matters here
  createSdkMcpServer: (cfg: { name: string }) => ({ type: 'sdk' as const, name: cfg.name, instance: {} }),
  tool: (name: string) => ({ name }),
}))

const { ClaudeAdapter } = await import('./index.js')

describe('AskUserQuestion in auto sessions (#171)', () => {
  it('question choices come up as a card, and the permission mode stays bypassPermissions', async () => {
    const events: NormalizedEvent[] = []
    const handle = await new ClaudeAdapter().createSession({ sessionId: 's1', cwd: '/x', permissionPreset: 'auto' }, (e) => events.push(e))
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
    const handle = await new ClaudeAdapter().createSession({ sessionId: 's2', cwd: '/x', permissionPreset: 'auto' }, (e) => events.push(e))
    const asks = () => events.filter((e) => e.type === 'approval_request').length
    const r = await answerOrCard(() => sdk.options!.canUseTool!('Bash', { command: 'touch cc-auto-probe.txt' }), asks)
    expect(r).toMatchObject({ behavior: 'deny' })
    expect(events.some((e) => e.type === 'approval_request')).toBe(false)
    await handle.dispose()
  })
})

/*
 * #382: Centralu's own tools are never asked about, under any preset (#93, and Codex's `default_tools_approval_mode:
 * 'approve'` since #363). Under auto a request reaches the callback only when an `ask` rule matched (the person's
 * own, or a trusted project's settings file), and the auto branch used to deny it before the exemption was reached:
 * a rule naming `mcp__centralu` refused the Centralu tools in auto while normal and safe let them through.
 */
describe("Centralu's own tools in auto sessions (#382)", () => {
  it('are allowed when an ask rule sends them to the callback, as under the other presets; anything else is still denied', async () => {
    const events: NormalizedEvent[] = []
    const handle = await new ClaudeAdapter().createSession(
      // An ordinary session's tools; they are never run here
      { sessionId: 's3', cwd: '/x', permissionPreset: 'auto', centraluTools: { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) } },
      (e) => events.push(e),
    )
    expect((await sdk.options!.canUseTool!('mcp__centralu__sessions', {})).behavior).toBe('allow')
    // The exemption is the full server name, not a prefix (#93)
    expect((await sdk.options!.canUseTool!('mcp__centralu__pw__navigate', {})).behavior).toBe('deny')
    expect((await sdk.options!.canUseTool!('mcp__app-notes__write', {})).behavior).toBe('deny')
    expect(events.some((e) => e.type === 'approval_request')).toBe(false)
    await handle.dispose()
  })
})

/*
 * #2134: under auto the refusal says why the CLI asked, as the CLI told it. Measured with CLI 2.1.316: a PreToolUse hook
 * that answers `ask` makes a `can_use_tool` request whose `decision_reason` is the hook's `permissionDecisionReason`
 * (`decision_reason_type: "hook"`), which the SDK passes as `decisionReason`; an `ask` rule comes as `matchedAskRule`.
 * The text used to name a settings rule for every ask, so a hook's ask sent an agent looking for a rule that was not there.
 */
describe('the auto refusal names why the CLI asked (#2134)', () => {
  it("carries a hook's reason, names a rule only when one matched, and says it does not know otherwise", async () => {
    const handle = await new ClaudeAdapter().createSession({ sessionId: 's4', cwd: '/x', permissionPreset: 'auto' }, () => {})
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
    // The mode asking is no news, a reason that is not text is not read, and a long one is cut
    expect(await ask({ decisionReason: 'The current permission mode requires approval for this tool' })).not.toContain('permission mode')
    expect(await ask({ decisionReason: { why: 'x' } })).toContain('the auto preset does not ask')
    expect((await ask({ decisionReason: 'y'.repeat(2_000) })).length).toBeLessThan(600)
    const none = await ask({})
    expect(none).toContain('the auto preset does not ask')
    expect(none).not.toContain('rule matched')
    await handle.dispose()
  })
})
