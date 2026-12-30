import { query } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withoutCrossSessionMessaging } from './cross-session.js'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Claude cross-session controls', () => {
  it('merges refusal and discovery denies without losing settings, tool denies or environment', () => {
    vi.stubEnv('CC_PEER_PROBE_INHERITED', 'inherited')
    vi.stubEnv('CLAUDE_CODE_HARBOR_KITE', '1')
    const options = {
      cwd: '/tmp',
      settingSources: ['user' as const],
      settings: { crossSessionInbound: 'accept' as const, permissions: { ask: ['Bash(*)'] }, env: { KEEP_SETTING: 'yes' } },
      disallowedTools: ['WebFetch', 'ListAgents'],
      env: { KEEP_ENV: 'yes', CLAUDE_CODE_HARBOR_KITE: '1' },
    }
    const result = withoutCrossSessionMessaging(options)
    expect(result.settings).toEqual({ ...options.settings, crossSessionInbound: 'refuse' })
    expect(result.disallowedTools).toEqual(['WebFetch', 'ListAgents', 'ListPeers'])
    expect(result.disallowedTools).not.toContain('SendMessage')
    expect(result.env.CC_PEER_PROBE_INHERITED).toBe('inherited')
    expect(result.env.KEEP_ENV).toBe('yes')
    expect(result.env.CLAUDE_CODE_HARBOR_KITE).toBe('0')
    expect(result.cwd).toBe(options.cwd)
    expect(result.settingSources).toBe(options.settingSources)
    expect(options.settings.crossSessionInbound).toBe('accept')
    expect(options.disallowedTools).toEqual(['WebFetch', 'ListAgents'])
    expect(options.env.CLAUDE_CODE_HARBOR_KITE).toBe('1')
    expect(process.env.CLAUDE_CODE_HARBOR_KITE).toBe('1')
  })

  it('refuses peers', () => {
    vi.stubEnv('CLAUDE_CODE_HARBOR_KITE', '1')
    const options = { settings: { crossSessionInbound: 'accept' as const }, disallowedTools: ['WebFetch'], env: { KEEP: 'yes' } }
    const result = withoutCrossSessionMessaging(options)
    expect(result.settings).toEqual({ crossSessionInbound: 'refuse' })
    expect(result.disallowedTools).toEqual(['WebFetch', 'ListAgents', 'ListPeers'])
    expect(result.disallowedTools).not.toContain('SendMessage')
    expect(result.env.CLAUDE_CODE_HARBOR_KITE).toBe('0')
    expect(result.env.KEEP).toBe('yes')
  })

  it('says how its settings travel, so the SDK writes no warning about it into the log at every start of the host', () => {
    const warned = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    const spawnClaudeCodeProcess = () => {
      throw new Error('not started')
    }
    expect(() => query({ prompt: 'hi', options: { ...withoutCrossSessionMessaging({}), spawnClaudeCodeProcess } })).toThrow('not started')
    expect(warned).not.toHaveBeenCalled()
  })

  it('blocks peers when no inline settings, denies or environment were supplied', () => {
    const result = withoutCrossSessionMessaging({})
    expect(result.settings.crossSessionInbound).toBe('refuse')
    expect(result.disallowedTools).toEqual(['ListAgents', 'ListPeers'])
    expect(result.env.CLAUDE_CODE_HARBOR_KITE).toBe('0')
  })
})

describe("the host's address and the session's credential in a Claude agent's environment (#1405)", () => {
  it('reaches the CLI when the session has them, and nothing of the kind when it does not', async () => {
    const { hostAccessEnv } = await import('../contract.js')
    const access = { url: 'ws://127.0.0.1:4100', credential: 'ccs1:s:mac' }
    const result = withoutCrossSessionMessaging({ env: hostAccessEnv(access) })
    expect(result.env).toMatchObject({ CC_HOST_URL: 'ws://127.0.0.1:4100', CC_HOST_CREDENTIAL: 'ccs1:s:mac' })
    expect(hostAccessEnv(undefined)).toEqual({})
  })
})
