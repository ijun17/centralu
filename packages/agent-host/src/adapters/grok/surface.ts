import type { AdapterSurface, SurfaceEnv, SurfaceInputs, ToolSurface } from '../contract.js'
import { acpCapabilities, acpInitialize } from '../acp/surface-kit.js'
import { realOs } from '../../os/real.js'
import { execText } from '../../os/exec.js'
import { GROK_ACP_ARGS, installedGrok } from './install.js'
import { SURFACE_BASELINE } from './surface-baseline.js'

/**
 * What the installed Grok Build offers (#270), read without a session and without a sign-in: its `--help` commands and the
 * capabilities its ACP server answers `initialize` with. It is one native program, so no bundle names its update kinds.
 * Read signed out, as the baseline was: in an empty Grok home of its own and without `XAI_API_KEY`, since a sign-in adds
 * an auth method (`cached_token`, measured on 1.0.106) and the person's settings are not the tool's
 */
async function gatherGrok(surface: SurfaceEnv): Promise<SurfaceInputs> {
  const os = realOs()
  const installed = await installedGrok(os)
  if (!installed) throw new Error('Grok Build is not installed on this machine (https://x.ai/cli)')
  const { launch, version } = installed
  const env: Record<string, string | undefined> = { ...os.env.all(), GROK_HOME: surface.tempDir() }
  delete env.XAI_API_KEY
  const help = await execText(launch.command, [...launch.args, '--help'], { timeoutMs: 30_000, env })
  const initialize = await acpInitialize({ command: launch.command, args: [...launch.args, ...GROK_ACP_ARGS], env }, 'grok-surface')
  return { version, help: help.stdout, initialize }
}

function readGrokSurface(inputs: SurfaceInputs): ToolSurface {
  const commands = (inputs.help ?? '').split(/^Commands:$/m)[1] ?? ''
  return {
    version: `grok ${inputs.version ?? 'unknown'}`,
    offered: {
      command: [...commands.matchAll(/^ {2}([a-z][\w-]*) /gm)].flatMap((m) => (m[1] ? [m[1]] : [])).sort(),
      capability: acpCapabilities(inputs.initialize),
    },
  }
}

export const GROK_SURFACE: AdapterSurface = {
  gather: gatherGrok,
  read: readGrokSurface,
  limitations: [
    {
      kind: 'capability',
      name: 'authMethods.grok.com',
      treatment: 'blocked',
      measured: 'grok 1.0.106, signed out: offered by initialize; session/new answered -32000 "Authentication required"',
      offeredWhenMeasured: true,
      note: 'Never called: a background session must not open a browser. Signing in stays `grok login` in a terminal.',
    },
  ],
  baseline: SURFACE_BASELINE,
}
