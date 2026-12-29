import { z } from 'zod'
import type { AdapterSurface, SurfaceEnv, SurfaceInputs, ToolSurface } from '../contract.js'
import { acpCapabilities, acpInitialize } from '../acp/surface-kit.js'
import { execText } from '../../os/exec.js'
import { realOs } from '../../os/real.js'
import { AGY_ACP_ARGS, AGY_OLD_HOME, installedAgy } from './install.js'
import { SURFACE_BASELINE } from './surface-baseline.js'

const USED: readonly (readonly [command: string, flag: string])[] = [
  ['acp', 'process-per-session'],
  ['login', 'status'],
  ['usage', 'json'],
]

async function gather(surface: SurfaceEnv): Promise<SurfaceInputs> {
  const os = realOs()
  const installed = await installedAgy(os)
  if (!installed) throw new Error('Antigravity CLI is not installed on this machine (https://antigravity.google/cli)')
  const { launch, version } = installed
  const home = surface.tempDir()
  const env = { ...os.env.all(), HOME: home, USERPROFILE: home, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }
  const help = await Promise.all(USED.map(([command]) => execText(launch.command, [...launch.args, command, '--help'], { timeoutMs: 30_000, env }).then((r) => r.stdout + r.stderr)))
  const names = (await os.files.promises.readFile(launch.command)).includes(AGY_OLD_HOME) ? AGY_OLD_HOME : ''
  const initialize = await acpInitialize({ command: launch.command, args: [...launch.args, ...AGY_ACP_ARGS], env }, 'antigravity-surface')
  return { version, help: JSON.stringify(help), names, initialize }
}

function readAgySurface(inputs: SurfaceInputs): ToolSurface {
  const help = z.array(z.string()).parse(JSON.parse(inputs.help ?? '[]'))
  const flags = USED.flatMap(([command, flag], i) => (new RegExp(`^\\s+--${flag}\\s`, 'm').test(help[i] ?? '') ? [`${command} --${flag}`] : []))
  return {
    version: `agy ${inputs.version ?? 'unknown'}`,
    offered: { command: [...(inputs.names ? [inputs.names] : []), ...flags], capability: acpCapabilities(inputs.initialize) },
  }
}

export const AGY_SURFACE: AdapterSurface = {
  gather,
  read: readAgySurface,
  limitations: ['auth.logout', 'authMethods.oauth-personal', 'authMethods.gemini-api-key', 'authMethods.agent-platform'].map((name) => ({
    kind: 'capability' as const,
    name,
    treatment: 'blocked' as const,
    measured: 'agy 1.6.5: offered at initialize, not called',
    offeredWhenMeasured: true,
    note: "Never called: the sign-in is the person's own. The person signs in from the tool's line, which runs `agy login`.",
  })),
  baseline: SURFACE_BASELINE,
}
