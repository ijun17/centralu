import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AdapterSurface, SurfaceInputs, SurfaceLimitation, ToolSurface } from '../contract.js'
import { helpSurface, methodsOf, needInput } from '../surface-read.js'
import { SURFACE_BASELINE } from './surface-baseline.js'

const FILES = ['ClientRequest.ts', 'ServerNotification.ts', 'ServerRequest.ts'] as const

const need = (inputs: SurfaceInputs, key: string): string => needInput(inputs, key, 'Codex')

export function readCodexSurface(inputs: SurfaceInputs): ToolSurface {
  const messages = new Set([
    ...methodsOf(need(inputs, 'ServerNotification.ts'), 'ServerNotification'),
    ...methodsOf(need(inputs, 'ServerRequest.ts'), 'ServerRequest'),
  ])
  return {
    version: need(inputs, 'codex --version').trim(),
    offered: {
      command: methodsOf(need(inputs, 'ClientRequest.ts'), 'ClientRequest'),
      message: [...messages].sort(),
      capability: helpSurface(need(inputs, 'codex --help')),
    },
  }
}

export const CODEX_LIMITATIONS: readonly SurfaceLimitation[] = [
  ...[
    'item/reasoning/textDelta',
    'item/mcpToolCall/progress',
    'item/commandExecution/terminalInteraction',
    'model/safetyBuffering/updated',
    'model/verification',
    'modelProvider/authRecoveryStarted',
    'modelProvider/authRecoveryCompleted',
    'skills/changed',
    'thread/reverted',
  ].map(
    (name): SurfaceLimitation => ({
      kind: 'message',
      name,
      treatment: 'dropped',
      measured: '2026-10-04, codex-cli 0.160.0 (#58 survey)',
      offeredWhenMeasured: true,
      note: 'The survey would show or store it, and nothing maps it yet: said once per session in host.log (`UnmappedTypes`).',
    }),
  ),
]

export const CODEX_SURFACE: AdapterSurface = {
  async gather(env) {
    const out = env.tempDir()
    await env.run('codex', ['app-server', 'generate-ts', '--out', out])
    const inputs: Record<string, string> = {
      'codex --version': await env.run('codex', ['--version']),
      'codex --help': await env.run('codex', ['--help']),
    }
    for (const f of FILES) inputs[f] = readFileSync(join(out, f), 'utf8')
    return inputs
  },
  read: readCodexSurface,
  limitations: CODEX_LIMITATIONS,
  baseline: SURFACE_BASELINE,
}
