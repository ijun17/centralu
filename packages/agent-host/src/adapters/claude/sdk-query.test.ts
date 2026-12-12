import { query } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeAutoCompactWindow, claudeCompactAt, claudeQueryOptions, compactPointOff, flagSettings } from './sdk-query.js'
import type { CreateSessionOpts } from '../contract.js'
import { ROLE_NAMES } from '../../tools/roles.js'
import { servedTools } from '../../tools/runner.js'
import { usage } from '../../tools/action-tool.js'
import { MAIL_TOOL } from '../../tools/mail-tool.js'
import { SHARED_PROMPT } from '../contract/system-prompt.js'

/**
 * What Claude Code is told in the flag layer (#1376): where it compacts by itself, per session and without touching a file,
 * next to the plugins that code intelligence turns off (#686). Nothing when Centralu does not set it.
 */
const off = { settings: { enabledPlugins: { 'ts-lsp': false as const } } }

describe('flagSettings', () => {
  it('passes autoCompactWindow, with auto-compact switched on so the person\'s own "off" does not defeat it', () => {
    expect(flagSettings({ autoCompactTokens: 120_000 }, {})).toEqual({ settings: { autoCompactEnabled: true, autoCompactWindow: 153_000 } })
    expect(flagSettings({ autoCompactTokens: 600_000 }, {})).toEqual({ settings: { autoCompactEnabled: true, autoCompactWindow: 633_000 } })
  })

  it("adds the CLI's 33,000-token buffer, so it compacts at the tokens meant, and keeps the window inside 100k to 1M", () => {
    expect(claudeAutoCompactWindow(120_000)).toBe(153_000)
    expect(claudeAutoCompactWindow(25_600)).toBe(100_000)
    expect(claudeAutoCompactWindow(990_000)).toBe(1_000_000)
    expect(flagSettings({ autoCompactTokens: 25_600 }, {})).toEqual({ settings: { autoCompactEnabled: true, autoCompactWindow: 100_000 } })
  })

  it('keeps the code intelligence plugins it already passed', () => {
    expect(flagSettings({ autoCompactTokens: 120_000 }, off)).toEqual({
      settings: { enabledPlugins: { 'ts-lsp': false }, autoCompactEnabled: true, autoCompactWindow: 153_000 },
    })
    expect(flagSettings({}, off)).toEqual(off)
  })

  it("passes no settings at all when Centralu does not set it, so the agent's own decide", () => {
    expect(flagSettings({}, {})).toEqual({})
  })
})

/** A role's tools; they are never called here */
const tools = (role: (typeof ROLE_NAMES)[number]): NonNullable<CreateSessionOpts['centraluTools']> => ({ role, served: () => servedTools(role), run: async () => ({ text: '' }) })

describe('the options of a session\'s query', () => {
  const options = (autoCompactTokens?: number, more: Partial<CreateSessionOpts> = {}) =>
    claudeQueryOptions({
      sessionId: 's1',
      userSettings: true,
      opts: { sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask', ...(autoCompactTokens ? { autoCompactTokens } : {}), ...more },
      executablePath: undefined,
      servers: {},
      permissionOptions: { permissionMode: 'default' },
      codeIntelligence: {},
      spawn: () => {
        throw new Error('not started')
      },
      canUseTool: () => Promise.resolve({ behavior: 'deny' as const, message: '' }),
    })
  it('carry the setting', () => {
    expect(options(120_000)).toMatchObject({ settings: { autoCompactWindow: 153_000, autoCompactEnabled: true } })
    // The cross-session refusal is always in the flag layer; Centralu adds nothing of its own to it
    expect(options().settings).toEqual({ crossSessionInbound: 'refuse' })
  })

  // Owner 12-05 night: Centralu does not turn an agent CLI's own tools off; its question shows as the session's card
  it("leave the CLI's own choice tool on for every session, one with Centralu's mail too", () => {
    for (const role of ROLE_NAMES) expect(options(undefined, { centraluTools: tools(role) }).disallowedTools, role).not.toContain('AskUserQuestion')
    expect(options().disallowedTools).not.toContain('AskUserQuestion')
  })

  it("append Centralu's system prompt for a session given its tools, before its role's lines, and nothing for one without (#2633)", () => {
    expect(options(undefined, { centraluTools: tools('session') }).systemPrompt).toEqual({ type: 'preset', preset: 'claude_code', append: SHARED_PROMPT })
    expect(options(undefined, { centraluTools: tools('session'), systemPromptAppend: 'Build the app.' }).systemPrompt).toMatchObject({ append: `${SHARED_PROMPT}\n\nBuild the app.` })
    expect(options()).not.toHaveProperty('systemPrompt')
  })
})

describe('a session whose choice tool is off is told how to ask (#1630)', () => {
  it('says it in the mail tool, for every role, each of which is served the tool: send, whose help offers choices', () => {
    for (const role of ROLE_NAMES) expect(servedTools(role).find((t) => t.name === 'mail')?.description, role).toContain('send {to, kind, text}: a new ask or note')
    expect(usage('mail', MAIL_TOOL.actions.find((a) => a.name === 'send')!)).toContain('add choices to offer answers to pick from')
  })
})

describe('thinking (#2062)', () => {
  it('asks the CLI for summarized thinking text, through the flag the SDK starts it with', () => {
    const specs: { args: string[] }[] = []
    const o = claudeQueryOptions({
      sessionId: 's1',
      userSettings: true,
      opts: { sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' },
      executablePath: '/nowhere/claude',
      servers: {},
      permissionOptions: { permissionMode: 'default' },
      codeIntelligence: {},
      spawn: (spec) => {
        specs.push(spec)
        throw new Error('not started')
      },
      canUseTool: () => Promise.resolve({ behavior: 'deny' as const, message: '' }),
    })
    // The real SDK builds the command line: the flag has to survive it, not only sit in the options
    expect(() => query({ prompt: 'hi', options: o })).toThrow('not started')
    const args = specs[0]?.args ?? []
    const at = args.indexOf('--thinking-display')
    expect(at).toBeGreaterThan(-1)
    expect(args[at + 1]).toBe('summarized')
    // And whether the model thinks stays the CLI's and the model's to decide
    expect(args).not.toContain('--thinking')
  })
})

describe('the task-list tools (#2063)', () => {
  afterEach(() => vi.unstubAllEnvs())
  /** The environment the real SDK starts the CLI with */
  const startedEnv = () => {
    const specs: { env: Record<string, string | undefined> }[] = []
    const o = claudeQueryOptions({
      sessionId: 's1',
      userSettings: true,
      opts: { sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask', hostAccess: { url: 'http://127.0.0.1:1', credential: 'c' } },
      executablePath: '/nowhere/claude',
      servers: {},
      permissionOptions: { permissionMode: 'default' },
      codeIntelligence: {},
      spawn: (spec) => {
        specs.push(spec)
        throw new Error('not started')
      },
      canUseTool: () => Promise.resolve({ behavior: 'deny' as const, message: '' }),
    })
    expect(() => query({ prompt: 'hi', options: o })).toThrow('not started')
    return specs[0]?.env ?? {}
  }

  it('are offered to a session the person works in, through the environment the SDK starts the CLI with', () => {
    vi.stubEnv('CLAUDE_CODE_ENABLE_TODO_TOOLS', undefined)
    expect(startedEnv()).toMatchObject({ CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', CC_HOST_URL: 'http://127.0.0.1:1' })
  })

  // Owner 12-05 night: the person's own value wins
  it("are the person's choice when their environment sets the variable", () => {
    vi.stubEnv('CLAUDE_CODE_ENABLE_TODO_TOOLS', '0')
    expect(startedEnv()).toMatchObject({ CLAUDE_CODE_ENABLE_TODO_TOOLS: '0' })
  })
})

describe("the CLI's process", () => {
  it('hands the SDK spec to the start as it is, which adds the host watch (#1654 Q3)', () => {
    const specs: unknown[] = []
    const o = claudeQueryOptions({
      sessionId: 's1',
      userSettings: true,
      opts: { sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' },
      executablePath: undefined,
      servers: {},
      permissionOptions: { permissionMode: 'default' },
      codeIntelligence: {},
      spawn: (spec) => {
        specs.push(spec)
        throw new Error('not started')
      },
      canUseTool: () => Promise.resolve({ behavior: 'deny' as const, message: '' }),
    })
    expect(() => o.spawnClaudeCodeProcess({ command: 'claude', args: ['-p'], env: {} })).toThrow('not started')
    expect(specs).toEqual([{ command: 'claude', args: ['-p'], env: {} }])
  })
})

describe('compactPointOff', () => {
  it('is quiet when the CLI compacts where the window it was passed says, and says where it should when it does not', () => {
    expect(compactPointOff(153_000, 120_000, 200_000)).toBeNull()
    expect(compactPointOff(153_000, 100_000, 1_000_000)).toBe(120_000)
    expect(compactPointOff(undefined, 100_000, 200_000)).toBeNull()
  })

  it('does not blame the buffer for a model whose own window is smaller than the one passed', () => {
    expect(compactPointOff(633_000, 167_000, 200_000)).toBeNull()
  })
})

describe('claudeCompactAt (#1553)', () => {
  it("is the point the CLI says, not the tokens asked for: asked 40k on a 200k model it compacts at 67k", () => {
    expect(claudeCompactAt({ autoCompactTokens: 40_000 }, 67_000)).toBe(67_000)
    expect(claudeCompactAt({ autoCompactTokens: 190_000 }, 167_000)).toBe(167_000)
  })

  it('is nothing for a process Centralu did not start to compact, whatever threshold the CLI reports', () => {
    expect(claudeCompactAt({}, 167_000)).toBeUndefined()
  })

  it('is nothing when the CLI reports no threshold', () => {
    expect(claudeCompactAt({ autoCompactTokens: 120_000 }, 0)).toBeUndefined()
  })
})
