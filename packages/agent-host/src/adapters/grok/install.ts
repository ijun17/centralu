import { parseCliVersion } from '@cc/protocol'
import type { Os } from '../../os/port.js'
import type { ToolLaunch } from '../../os/rules.js'
import { execText } from '../../os/exec.js'

/** Its ACP server. `--no-leader`: `[cli] use_leader = true` would route a session through a shared process that outlives ours */
export const GROK_ACP_ARGS: readonly string[] = ['agent', '--no-leader', 'stdio']

/** `GROK_HOME`, else `~/.grok`, as the CLI and its official installs read it (1.0.106) */
export function grokHome(os: Pick<Os, 'env' | 'paths'>): string {
  return os.env.get('GROK_HOME') || os.paths.path.join(os.env.home, '.grok')
}

/**
 * Every official install puts the native program in `<grok home>/bin`, where a launcher on PATH leads, so it is started
 * directly (npm's launcher on Windows is Node starting it as a child); one elsewhere (`GROK_BIN_DIR`) is found on PATH
 */
export function findGrok(os: Pick<Os, 'env' | 'paths' | 'files' | 'tools'>): ToolLaunch | null {
  const bin = os.paths.path.join(grokHome(os), 'bin')
  const own = ['grok.exe', 'grok'].map((name) => os.paths.path.join(bin, name)).find((path) => os.files.existsSync(path))
  if (own) return { command: own, args: [] }
  const found = os.tools.find('grok')
  return found ? os.tools.resolve(found) : null
}

/** Measured answer: `grok 1.0.106 (f5c6f2a85b5a)`. Another program named `grok` answers otherwise */
function grokVersionOf(stdout: string): string | null {
  return stdout.trim().startsWith('grok ') ? parseCliVersion(stdout) : null
}

export async function installedGrok(os: Pick<Os, 'env' | 'paths' | 'files' | 'tools' | 'processes'>): Promise<{ launch: ToolLaunch; version: string } | null> {
  const launch = findGrok(os)
  if (!launch) return null
  const out = await execText(launch.command, [...launch.args, '--version'], { timeoutMs: 20_000 }, os).then((r) => r.stdout, () => '')
  const version = grokVersionOf(out)
  return version ? { launch, version } : null
}

/**
 * Its stored sign-in (only looked for, never read) or its fallback `XAI_API_KEY` (docs 02-authentication.md). A stored one
 * that stopped working shows at the session's start, refused with -32000
 */
export function grokSignedIn(os: Pick<Os, 'env' | 'paths' | 'files'>): boolean {
  return os.files.existsSync(os.paths.path.join(grokHome(os), 'auth.json')) || Boolean(os.env.get('XAI_API_KEY'))
}
