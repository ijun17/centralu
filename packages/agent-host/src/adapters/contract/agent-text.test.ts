import { describe, expect, it } from 'vitest'
import { ASSISTANT_KIND, type ToolName } from '@cc/protocol'
import type { CreateSessionOpts, SessionToolCalls } from '../contract.js'
import { acpMcpServers } from '../acp/session.js'
import type { AcpProfile } from '../acp/profile.js'
import { openCodeProfile } from '../opencode/index.js'
import { antigravityProfile } from '../antigravity/index.js'
import { grokProfile } from '../grok/index.js'
import { claudeQueryOptions } from '../claude/sdk-query.js'
import { startThreadParams } from '../codex/thread-open.js'
import { createAdapters } from '../registry.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from './system-prompt.js'
import { agentTextOf, sessionRole } from './agent-text.js'
import { servedTools } from '../../tools/runner.js'
import { NO_GIT } from '../codex/no-git.test-helpers.js'

const serverText = (profile: AcpProfile, opts: CreateSessionOpts) =>
  (acpMcpServers(opts, profile.capabilities.instructionChannel) as { env: { name: string; value: string }[] }[])[0]?.env.find((e) => e.name === 'CC_INSTRUCTIONS')?.value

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
          codeIntelligence: {},
          spawn: () => {
            throw new Error('not started')
          },
          canUseTool: () => Promise.resolve({ behavior: 'deny' as const, message: '' }),
          onElicitation: () => Promise.resolve(null),
        }) as { systemPrompt?: { append?: string } }
      ).systemPrompt?.append,
  },
  { name: 'codex', told: (opts) => startThreadParams(opts, {}, {}).developerInstructions as string | undefined },
  {
    name: 'antigravity',
    told: (opts) => (antigravityProfile().shape?.sessionMeta?.(opts) as { antigravity?: { systemPrompt?: { append?: string } } } | undefined)?.antigravity?.systemPrompt?.append,
  },
  { name: 'grok', told: (opts) => (grokProfile().shape?.sessionMeta?.(opts) as { rules?: string } | undefined)?.rules },
  { name: 'opencode', told: (opts) => serverText(openCodeProfile(), opts) },
]

const tools = { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) } satisfies SessionToolCalls
const bare: CreateSessionOpts = { sessionId: 's1', cwd: '/work' }
const served: CreateSessionOpts = { ...bare, centraluTools: tools, centraluBridge: { url: 'ws://127.0.0.1:0', token: 'tok' } }

describe('the text a session is told', () => {
  it("is the shared lines where its tools reach it, then its role's lines", () => {
    expect(agentTextOf(served)).toBe(SHARED_PROMPT)
    expect(agentTextOf({ ...served, systemPromptAppend: 'A role.' })).toBe(`${SHARED_PROMPT}\n\nA role.`)
    expect(agentTextOf({ ...bare, systemPromptAppend: 'A role.' })).toBe('A role.')
    expect(agentTextOf(bare)).toBeUndefined()
    expect(agentTextOf(served, false)).toBeUndefined()
  })

  it("gives the Assistant its role with the approved skills and the past conversation, and every other session none", () => {
    const parts = { skills: () => [{ name: 'tidy', content: 'Keep it short.' }], past: '\nPAST' }
    const skills = '\n\n## Approved skills (procedures the person has approved — follow them in the matching situation)\n### tidy\nKeep it short.'
    expect(sessionRole({ kind: ASSISTANT_KIND }, parts)).toBe(`${ASSISTANT_PROMPT}${skills}\nPAST`)
    expect(sessionRole({ kind: ASSISTANT_KIND }, { ...parts, skills: () => [] })).toBe(`${ASSISTANT_PROMPT}\nPAST`)
    for (const kind of ['worker', 'coordinator'] as const) expect(sessionRole({ kind }, parts), kind).toBeUndefined()
  })
})

describe('every tool is told the same text', () => {
  it('covers every tool there is', () => {
    expect(TOOLS.map((t) => t.name).sort()).toEqual([...createAdapters({ git: NO_GIT }).keys()].sort())
  })

  it('gives the text through one channel: only OpenCode has no other than the server’s instructions', () => {
    for (const profile of [antigravityProfile(), grokProfile()]) expect(serverText(profile, served), profile.descriptor.name).toBeUndefined()
    expect(openCodeProfile().shape?.sessionMeta?.(served)).toBeUndefined()
  })

  const cases: [string, CreateSessionOpts, string | undefined][] = [
    ['the Assistant', { ...served, systemPromptAppend: ASSISTANT_PROMPT }, `${SHARED_PROMPT}\n\n${ASSISTANT_PROMPT}`],
    ['a session', served, SHARED_PROMPT],
    ['a session with neither', bare, undefined],
  ]
  describe.each(cases)('%s', (_seat, opts, want) => {
    it.each(TOOLS)('$name', ({ told }) => {
      expect(told(opts)).toBe(want)
    })
  })

  it.each(TOOLS.filter((t) => t.name !== 'opencode'))('a session without Centralu tools, with a role: $name', ({ told }) => {
    expect(told({ ...bare, systemPromptAppend: 'Only a role.' })).toBe('Only a role.')
  })
})
