import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AdapterSurface, SurfaceInputs, SurfaceLimitation, ToolSurface } from '../contract.js'
import { compareSurface, surfaceLogLines } from '../surface-drift.js'
import { Declarations, helpSurface, literalsOf, needInput } from '../surface-read.js'
import { SURFACE_BASELINE } from './surface-baseline.js'

const SDK = '@anthropic-ai/claude-agent-sdk'

const need = (inputs: SurfaceInputs, key: string): string => needInput(inputs, key, 'Claude')

export function readClaudeSurface(inputs: SurfaceInputs): ToolSurface {
  const d = new Declarations(need(inputs, 'sdk.d.ts'))
  const messages = new Set<string>()
  for (const object of d.objectsOf(d.find('StdoutMessage') !== null ? 'StdoutMessage' : 'SDKMessage')) {
    for (const type of literalsOf(object, 'type')) {
      const subtypes = type === 'system' ? literalsOf(object, 'subtype') : []
      if (subtypes.length === 0) messages.add(type)
      for (const s of subtypes) messages.add(`system/${s}`)
    }
  }
  if (messages.size === 0) throw new Error('the SDK message union carries no type: did its shape change?')
  const capabilities = new Set([
    ...d.members('Options').map((n) => `option:${n}`),
    ...d.members('Query').map((n) => `query:${n}`),
    ...helpSurface(need(inputs, 'claude --help')),
  ])
  const sdk = (JSON.parse(need(inputs, 'package.json')) as { version?: string }).version ?? '?'
  return {
    version: `${need(inputs, 'claude --version').trim()} · SDK ${sdk}`,
    offered: { message: [...messages].sort(), capability: [...capabilities].sort() },
  }
}

export const CLAUDE_LIMITATIONS: readonly SurfaceLimitation[] = [
  {
    kind: 'command',
    name: 'goal',
    treatment: 'blocked',
    measured: '2026-09-07, SDK 0.3.231 and 0.3.263',
    offeredWhenMeasured: false,
    followsOffer: true,
    note:
      'Headless, the model only role-played the goal hook, so `/goal` was refused here. The CLI offers it since 2.1.282 ' +
      "(2026-10-03); the session now sends it when the CLI's command list has it and refuses it otherwise (session.ts).",
  },
  {
    kind: 'message',
    name: 'active_goal',
    treatment: 'worked-around',
    measured: '2026-10-03, CLI 2.1.282 through SDK 0.3.263',
    offeredWhenMeasured: true,
    note:
      'Declared, but the CLI writes it to stdout only in a remote session, so the goal badge is read off the stream ' +
      '(`ClaudeGoalTracker`). When a CLI sends it, the tracker stands down.',
  },
  {
    kind: 'message',
    name: 'system/session_writes_lost',
    treatment: 'dropped',
    measured: '2026-12-31, read in SDK 0.3.358',
    offeredWhenMeasured: true,
    note:
      'The disk was full and lines of the conversation were not saved. The CLI says it as it exits, and after the `close()` that ' +
      'ends a session the SDK delivers nothing more, so mostly it cannot be seen; if it comes, host.log names it (`UnmappedTypes`).',
  },
  ...['auth_status', 'tool_use_summary', 'system/memory_recall'].map(
    (name): SurfaceLimitation => ({
      kind: 'message',
      name,
      treatment: 'dropped',
      measured: '2026-10-04, CLI 2.1.282 and SDK 0.3.263 (#58 survey)',
      offeredWhenMeasured: true,
      note: 'The survey would show or store it, and nothing maps it yet: said once per session in host.log (`UnmappedTypes`).',
    }),
  ),
]

export function initSurfaceLines(
  sessionId: string,
  slashCommands: readonly unknown[],
  limitations: readonly SurfaceLimitation[] = CLAUDE_LIMITATIONS,
): string[] {
  const command = slashCommands.filter((c): c is string => typeof c === 'string')
  return surfaceLogLines('claude', sessionId, compareSurface({ version: 'init', offered: { command } }, limitations))
}

export const CLAUDE_SURFACE: AdapterSurface = {
  async gather(env) {
    const sdk = await env.packageDir(SDK)
    return {
      'package.json': readFileSync(join(sdk, 'package.json'), 'utf8'),
      'sdk.d.ts': readFileSync(join(sdk, 'sdk.d.ts'), 'utf8'),
      'claude --version': await env.run('claude', ['--version']),
      'claude --help': await env.run('claude', ['--help']),
    }
  },
  read: readClaudeSurface,
  limitations: CLAUDE_LIMITATIONS,
  baseline: SURFACE_BASELINE,
}
