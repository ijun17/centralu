import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { AdapterSurface, SurfaceInputs, ToolSurface } from '../contract.js'
import { acpCapabilities, acpInitialize } from '../acp/surface-kit.js'
import { findOpenCode } from './install.js'
import { SURFACE_BASELINE } from './surface-baseline.js'
import { execText } from '../../os/exec.js'

const RELIED_ON = [
  '/api/credential',
  '/api/experimental/migration/v1',
  '/api/integration',
  '_session/steering',
  'chatgpt-headless',
  'opencode/session/child_update',
  'provider.quota',
  'session.execution.failed',
  'session.execution.interrupted',
  'session.execution.started',
  'session.execution.succeeded',
  'session.inbox.delivered',
]

async function gather(): Promise<SurfaceInputs> {
  const install = findOpenCode()
  if (!install) throw new Error('OpenCode is not installed on this machine (npm i -g @opencode/cli)')
  const [{ stdout: version }, shown] = await Promise.all([
    execText(install.command, [...install.args, '--version'], { timeoutMs: 30_000 }),
    execText(install.command, [...install.args, '--help'], { timeoutMs: 30_000 }),
  ])
  const help = shown.stdout + shown.stderr
  const initialize = await acpInitialize({ command: install.command, args: [...install.args, 'acp'], env: process.env }, 'opencode-surface')
  const binary = readFileSync(install.command).toString('latin1')
  const names = new Set([...RELIED_ON.filter((name) => binary.includes(`"${name}"`)), ...[...binary.matchAll(/sessionUpdate:"([a-z_]+)"/g)].flatMap((m) => (m[1] ? [m[1]] : []))])
  return { version: version.trim(), help, initialize, bundle: JSON.stringify([...names].sort()) }
}

function readOpenCodeSurface(inputs: SurfaceInputs): ToolSurface {
  const commands = [...(inputs.help ?? '').replace(/^.*SUBCOMMANDS/s, '').matchAll(/^ {2}([a-z][\w-]*)/gm)].flatMap((m) => (m[1] ? [m[1]] : []))
  return {
    version: inputs.version ?? 'opencode',
    offered: {
      command: [...new Set(commands)].sort(),
      message: z.array(z.string()).parse(JSON.parse(inputs.bundle ?? '[]')).sort(),
      capability: acpCapabilities(inputs.initialize),
    },
  }
}

const MEASURED = 'opencode 2.7.0, 2026-12-31'

export const OPENCODE_SURFACE: AdapterSurface = {
  gather,
  read: readOpenCodeSurface,
  limitations: [
    {
      kind: 'capability',
      name: 'authMethods.opencode-login',
      treatment: 'blocked',
      measured: `${MEASURED}: session/new works without authenticate (its own free models), and a provider's key is the person's OpenCode settings`,
      offeredWhenMeasured: true,
      note: 'Never called: ChatGPT, GitHub Copilot and SuperGrok are signed in to with a code from the first screen, over OpenCode’s own server; other providers with `opencode auth login` in a terminal.',
    },
    {
      kind: 'capability',
      name: 'sessionCapabilities.resume',
      treatment: 'dropped',
      measured: `${MEASURED}: session/load answered in 5 to 8 ms and session/resume in 2 to 3 ms, for a conversation of one turn`,
      offeredWhenMeasured: true,
      note: 'A conversation is reopened with session/load, as for the other ACP tools; its replay is dropped.',
    },
  ],
  baseline: SURFACE_BASELINE,
}
