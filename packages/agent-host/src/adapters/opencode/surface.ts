import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { AdapterSurface, SurfaceInputs, ToolSurface } from '../contract.js'
import { acpCapabilities, acpInitialize } from '../acp/surface-kit.js'
import { findOpenCode } from './install.js'
import { SURFACE_BASELINE } from './surface-baseline.js'
import { execText } from '../../os/exec.js'


async function gather(): Promise<SurfaceInputs> {
  const install = findOpenCode()
  if (!install) throw new Error('OpenCode is not installed on this machine (npm i -g opencode-ai)')
  const [{ stdout: version }, shown] = await Promise.all([
    execText(install.command, [...install.args, '--version'], { timeoutMs: 30_000 }),
    execText(install.command, [...install.args, '--help'], { timeoutMs: 30_000 }),
  ])
  const help = shown.stdout + shown.stderr
  const initialize = await acpInitialize({ command: install.command, args: [...install.args, 'acp'], env: process.env }, 'opencode-surface')
  const names = new Set([...readFileSync(install.command).toString('latin1').matchAll(/sessionUpdate:"([a-z_]+)"/g)].flatMap((m) => (m[1] ? [m[1]] : [])))
  return { version: version.trim(), help, initialize, bundle: JSON.stringify([...names].sort()) }
}

function readOpenCodeSurface(inputs: SurfaceInputs): ToolSurface {
  const commands = [...(inputs.help ?? '').matchAll(/^ {2}opencode ([a-z][\w-]*)/gm)].flatMap((m) => (m[1] ? [m[1]] : []))
  return {
    version: `opencode ${inputs.version ?? 'unknown'}`,
    offered: {
      command: [...new Set(commands)].sort(),
      message: z.array(z.string()).parse(JSON.parse(inputs.bundle ?? '[]')).sort(),
      capability: acpCapabilities(inputs.initialize),
    },
  }
}

const MEASURED = 'opencode 1.19.4, 2026-10-26'

export const OPENCODE_SURFACE: AdapterSurface = {
  gather,
  read: readOpenCodeSurface,
  limitations: [
    {
      kind: 'message',
      name: 'compaction_update',
      treatment: 'worked-around',
      measured: `${MEASURED}: /compact ran with the client advertising session.compaction and sent no compaction frame, only text and a smaller usage_update`,
      offeredWhenMeasured: false,
      note: 'Its compaction is read from the turn of a /compact (infersCompaction): ended end_turn without a usage of its own (an ordinary turn has one) and with a reading above 0 (0 when it failed or was stopped). When this kind appears, the frames can replace the inference.',
    },
    {
      kind: 'capability',
      name: 'authMethods.opencode-login',
      treatment: 'blocked',
      measured: `${MEASURED}: session/new works without authenticate (its own free models), and a provider's key is the person's OpenCode settings`,
      offeredWhenMeasured: true,
      note: 'Never called: ChatGPT, GitHub Copilot and SuperGrok are signed in to with a code from the first screen, over `opencode serve`; other providers with `opencode auth login` in a terminal.',
    },
    {
      kind: 'capability',
      name: 'sessionCapabilities.resume',
      treatment: 'dropped',
      measured: `${MEASURED}: session/load answered in about 1 s, session/resume in about 45 s`,
      offeredWhenMeasured: true,
      note: 'A conversation is reopened with session/load, whose replay is dropped.',
    },
    {
      kind: 'message',
      name: 'config_option_update',
      treatment: 'dropped',
      measured: MEASURED,
      offeredWhenMeasured: true,
      note: 'The model and mode options are not offered in the settings menu yet; the person’s OpenCode default model runs.',
    },
  ],
  baseline: SURFACE_BASELINE,
}
