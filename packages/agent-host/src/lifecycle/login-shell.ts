import { isObj, tryParseJson } from '../kernel/json-value.js'
import { ensureToolPath, whichTool, type ToolPath } from '../env-path.js'
import { familyOf } from '../os.js'
import type { Os } from '../os/port.js'

export function askForThePath(handed: string | undefined, leaving: () => boolean) {
  const answer = ensureToolPath(handed)
  const known = answer.then((found) => {
    if (found.source !== 'unchanged') {
      console.error(`[agent-host] PATH augmented (${found.source === 'shell' ? 'login shell' : 'default candidates'}) ${Math.round(performance.now())} ms after the start`)
    }
    return leaving() ? new Promise<never>(() => {}) : undefined
  })
  return { known, node: (os: Os) => known.then(async () => nodeOfTheShell((await answer).shell, os)) }
}

export type NodeOfTheShell = { path: string; version: string }

const ASK_MS = 10_000
const SAY_ITSELF = 'JSON.stringify({ path: process.execPath, version: process.version })'

export async function nodeOfTheShell(
  shell: ToolPath['shell'],
  os: Pick<Os, 'env' | 'files' | 'paths' | 'processes'>,
  find: (folders: string) => string | null = (PATH) => whichTool('node', { PATH }),
  family = familyOf(),
): Promise<NodeOfTheShell | null | undefined> {
  const own = { path: os.files.realpathNativeSync(os.env.execPath), version: process.version }
  if (family === 'windows') return own
  if (shell.length === 0) return undefined
  const found = find(shell.join(os.paths.path.delimiter))
  if (!found) return null
  const real = os.files.realpathNativeSync(found)
  if (real === own.path) return own
  const { stdout } = await os.processes.run(found, ['-p', SAY_ITSELF], { cwd: os.env.home, timeoutMs: ASK_MS })
  const said = tryParseJson(stdout.toString('utf8'))
  if (!isObj(said) || typeof said.path !== 'string' || typeof said.version !== 'string') return null
  return os.files.realpathNativeSync(said.path) === real ? { path: real, version: said.version } : null
}
