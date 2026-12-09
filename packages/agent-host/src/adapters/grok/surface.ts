import type { AdapterSurface, SurfaceInputs, ToolSurface } from '../contract.js'
import { acpCapabilities, acpInitialize } from '../acp/surface-kit.js'
import { realOs } from '../../os/real.js'
import { execText } from '../../os/exec.js'
import { findGrok, GROK_ACP_ARGS, grokVersionOf } from './install.js'
import { SURFACE_BASELINE } from './surface-baseline.js'

/**
 * What the installed Grok Build offers (#270), read without a session and without a sign-in: its `--help` commands and the
 * capabilities its ACP server answers `initialize` with. It is one native program, so no bundle names its update kinds
 */
async function gather(): Promise<SurfaceInputs> {
  const os = realOs()
  const install = findGrok(os)
  if (!install) throw new Error('Grok Build is not installed on this machine (https://x.ai/cli)')
  const version = await execText(install.command, [...install.args, '--version'], { timeoutMs: 30_000 })
  const help = await execText(install.command, [...install.args, '--help'], { timeoutMs: 30_000 })
  const initialize = await acpInitialize({ command: install.command, args: [...install.args, ...GROK_ACP_ARGS], env: os.env.all() }, 'grok-surface')
  return { version: version.stdout, help: help.stdout, initialize }
}

function readGrokSurface(inputs: SurfaceInputs): ToolSurface {
  const commands = (inputs.help ?? '').split(/^Commands:$/m)[1] ?? ''
  return {
    version: `grok ${grokVersionOf(inputs.version ?? '') ?? 'unknown'}`,
    offered: {
      command: [...commands.matchAll(/^ {2}([a-z][\w-]*) /gm)].flatMap((m) => (m[1] ? [m[1]] : [])).sort(),
      capability: acpCapabilities(inputs.initialize),
    },
  }
}

export const GROK_SURFACE: AdapterSurface = {
  gather,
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
