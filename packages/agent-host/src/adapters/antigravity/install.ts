import { errorMessage } from '@cc/protocol'
import type { Os } from '../../os/port.js'
import type { ToolLaunch } from '../../os/rules.js'
import { execText, isExecFailure } from '../../os/exec.js'
import { installedCli, needsNewer } from '../core/installed-cli.js'

export const AGY_ACP_ARGS: readonly string[] = ['acp', '--process-per-session']
export const AGY_OLD_HOME = 'GEMINI_HOME'

const OLDEST = '1.6.2'

export type AgyOs = Pick<Os, 'env' | 'paths' | 'files' | 'tools' | 'processes'>

export function findAgy(os: Omit<AgyOs, 'processes'>): ToolLaunch | null {
  const at = os.paths.path
  const local = os.env.get('LOCALAPPDATA')
  const own = [...(local ? [at.join(local, 'agy', 'bin', 'agy.exe')] : []), at.join(os.env.home, '.local', 'bin', 'agy')].find((path) => os.files.existsSync(path))
  if (own) return { command: own, args: [] }
  const found = os.tools.find('agy')
  return found ? os.tools.resolve(found) : null
}

export const installedAgy = (os: AgyOs) => installedCli(findAgy(os), (said) => (/^\d+\.\d+\.\d+\S*$/.test(said) ? said : null), os)

export const tooOld = (version: string) => needsNewer('Antigravity CLI', OLDEST, version, 'Run agy update.')

export function agySignedIn(launch: ToolLaunch, os: AgyOs): Promise<boolean | null> {
  return execText(launch.command, [...launch.args, 'login', '--status'], { timeoutMs: 20_000 }, os).then(
    () => true,
    (e: unknown) => (isExecFailure(e) && e.code === 1 && !e.ended ? false : null),
  )
}

const ownFolder = (dataDir: string, os: Pick<Os, 'paths'>) => os.paths.path.join(dataDir, 'tools', 'antigravity')

export async function removeOwnPrograms(dataDir: string, os: Pick<Os, 'paths' | 'files'>): Promise<void> {
  const folder = ownFolder(dataDir, os)
  const names = await os.files.promises.readdir(folder).catch((): string[] => [])
  for (const name of names.filter((n) => /^\d+\.\d+\.\d+/.test(n))) {
    await os.files.promises.rm(os.paths.path.join(folder, name), { recursive: true, force: true }).catch((e: unknown) => console.error(`[antigravity] the unused program ${name} could not be removed: ${errorMessage(e)}`))
  }
}

export function oldConversations(dataDir: string, os: Pick<Os, 'env' | 'paths' | 'files'>): Record<string, string> {
  const at = os.paths.path
  const home = at.join(ownFolder(dataDir, os), 'gemini-home')
  return !os.env.get(AGY_OLD_HOME) && os.files.existsSync(at.join(home, 'antigravity-acp', 'conversations')) ? { [AGY_OLD_HOME]: home } : {}
}
