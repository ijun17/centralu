import { describe, expect, it } from 'vitest'
import { ASSISTANT_KIND, type ToolName } from '@cc/protocol'
import type { CreateSessionOpts, SessionToolCalls } from '../adapters/contract.js'
import { cursorProfile } from '../adapters/cursor-agent/index.js'
import { openCodeProfile } from '../adapters/opencode/index.js'
import { antigravityProfile } from '../adapters/antigravity/index.js'
import { claudeQueryOptions } from '../adapters/claude/sdk-query.js'
import { startThreadParams } from '../adapters/codex/thread-open.js'
import { createAdapters } from '../adapters/registry.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from './system-prompt.js'
import { agentTextOf, sessionRole } from './agent-text.js'

/**
 * Every tool is told the same text for the same session (`agentTextOf`, docs/agent-host/tool-profiles.md "One system
 * prompt"), read here from each adapter's own transport: Claude's query options, Codex's `thread/start` and Antigravity's
 * session meta. The tools that take no system prompt read it before the conversation's first prompt, which only a running
 * ACP session shows (adapters/acp/session.test.ts).
 */
const FIRST_PROMPT: readonly ToolName[] = ['cursor-agent', 'opencode']

const TOOLS: { name: ToolName; told: (opts: CreateSessionOpts) => string | undefined }[] = [
  {
    name: 'claude',
    told: (opts) =>
      (
        claudeQueryOptions({
          sessionId: opts.sessionId,
          userSettings: true,
          opts,
          executablePath: undefined,
          servers: {},
          permissionOptions: { permissionMode: 'default' },
          codeIntelligence: {},
          spawn: () => {
            throw new Error('not started')
          },
          canUseTool: () => Promise.resolve({ behavior: 'deny' as const, message: '' }),
        }) as { systemPrompt?: { append?: string } }
      ).systemPrompt?.append,
  },
  { name: 'codex', told: (opts) => startThreadParams(opts, {}, {}).developerInstructions as string | undefined },
  {
    name: 'antigravity',
    told: (opts) => (antigravityProfile().shape?.sessionMeta?.(opts) as { antigravity?: { systemPrompt?: { append?: string } } } | undefined)?.antigravity?.systemPrompt?.append,
  },
]

const tools = { role: 'session', run: async () => ({ text: '' }) } satisfies SessionToolCalls
const bare: CreateSessionOpts = { sessionId: 's1', cwd: '/work', permissionPreset: 'normal' }
const served: CreateSessionOpts = { ...bare, centraluTools: tools, centraluBridge: { url: 'ws://127.0.0.1:0', token: 'tok' } }

describe('the text a session is told', () => {
  it("is the shared lines where its tools reach it, then its role's lines", () => {
    expect(agentTextOf(served)).toBe(SHARED_PROMPT)
    expect(agentTextOf({ ...served, systemPromptAppend: 'A role.' })).toBe(`${SHARED_PROMPT}\n\nA role.`)
    expect(agentTextOf({ ...bare, systemPromptAppend: 'A role.' })).toBe('A role.')
    expect(agentTextOf(bare)).toBeUndefined()
    // A transport whose tools do not reach the agent tells it none of their lines
    expect(agentTextOf(served, false)).toBeUndefined()
  })

  it("gives the Assistant its role with the approved skills and the past conversation, and every other session none", () => {
    const parts = { skills: () => [{ name: 'tidy', content: 'Keep it short.' }], past: '\nPAST', instructions: () => '' }
    const skills = '\n\n## Approved skills (procedures the person has approved — follow them in the matching situation)\n### tidy\nKeep it short.'
    expect(sessionRole({ kind: ASSISTANT_KIND }, parts)).toBe(`${ASSISTANT_PROMPT}${skills}\nPAST`)
    expect(sessionRole({ kind: ASSISTANT_KIND }, { ...parts, skills: () => [] })).toBe(`${ASSISTANT_PROMPT}\nPAST`)
    for (const kind of ['worker', 'coordinator'] as const) expect(sessionRole({ kind }, parts), kind).toBeUndefined()
  })

  it("gives every session in a project the project's instructions, whoever started it (design §12)", () => {
    const parts = { skills: () => [], past: '', instructions: () => ' Use pwsh. ' }
    const told = "The person's standing instructions for sessions in this project, from the project's settings on this computer:\nUse pwsh."
    expect(sessionRole({ kind: 'worker' }, parts)).toBe(told)
    expect(sessionRole({ kind: 'worker' }, { ...parts, instructions: () => ' \n ' })).toBeUndefined()
  })
})

describe('every tool is told the same text', () => {
  it('covers every tool there is', () => {
    expect([...TOOLS.map((t) => t.name), ...FIRST_PROMPT].sort()).toEqual([...createAdapters().keys()].sort())
    for (const p of [cursorProfile(), openCodeProfile()]) expect(p.capabilities.instructionChannel, p.descriptor.name).not.toBe('developer')
  })

  const cases: [string, CreateSessionOpts, string | undefined][] = [
    ['the Assistant', { ...served, systemPromptAppend: ASSISTANT_PROMPT }, `${SHARED_PROMPT}\n\n${ASSISTANT_PROMPT}`],
    ['a session', served, SHARED_PROMPT],
    ['a session without Centralu tools, with a role', { ...bare, systemPromptAppend: 'Only a role.' }, 'Only a role.'],
    ['a session with neither', bare, undefined],
  ]
  describe.each(cases)('%s', (_seat, opts, want) => {
    it.each(TOOLS)('$name', ({ told }) => {
      expect(told(opts)).toBe(want)
    })
  })
})
