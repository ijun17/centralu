import { createHash } from 'node:crypto'
import { parseCliVersion } from '@cc/protocol'
import { jsonObject } from '../../kernel/json-value.js'
import type { Os } from '../../os/port.js'
import type { ToolLaunch } from '../../os/rules.js'
import { execText } from '../../os/exec.js'

export const GROK_ACP_ARGS: readonly string[] = ['agent', '--no-leader', 'stdio']

export function grokHome(os: Pick<Os, 'env' | 'paths'>): string {
  return os.env.get('GROK_HOME') || os.paths.path.join(os.env.home, '.grok')
}

function ownGrok(os: Pick<Os, 'env' | 'paths' | 'files'>): string | undefined {
  const bin = os.paths.path.join(grokHome(os), 'bin')
  return ['grok.exe', 'grok'].map((name) => os.paths.path.join(bin, name)).find((path) => os.files.existsSync(path))
}

export const grokPath = (os: Pick<Os, 'env' | 'paths' | 'files' | 'tools'>): string | null => ownGrok(os) ?? os.tools.find('grok')

export function findGrok(os: Pick<Os, 'env' | 'paths' | 'files' | 'tools'>): ToolLaunch | null {
  const own = ownGrok(os)
  if (own) return { command: own, args: [] }
  const found = os.tools.find('grok')
  return found ? os.tools.resolve(found) : null
}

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

export function grokSignedIn(os: Pick<Os, 'env' | 'paths' | 'files'>): boolean {
  return storedSignIn(os) !== null || Boolean(os.env.get('XAI_API_KEY'))
}

export function grokSignInStamp(os: Pick<Os, 'env' | 'paths' | 'files'>): string | undefined {
  const stored = storedSignIn(os)
  return stored === null ? undefined : createHash('sha256').update(stored).digest('hex')
}

function storedSignIn(os: Pick<Os, 'env' | 'paths' | 'files'>): string | null {
  const file = os.paths.path.join(grokHome(os), 'auth.json')
  try {
    const text = os.files.readFileSync(file, 'utf8')
    return Object.keys(jsonObject(text)).length > 0 ? text : null
  } catch {
    return null
  }
}
