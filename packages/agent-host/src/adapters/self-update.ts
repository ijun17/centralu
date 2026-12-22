import { stripVTControlCharacters } from 'node:util'
import type { ToolLaunch } from '../tool-launch.js'

export type UpdateRun = (launch: ToolLaunch) => Promise<{ code: number | null; out: string; err: string }>

const REASON_CHARS = 300

const short = (said: string): string => (said.length > REASON_CHARS ? `${said.slice(0, REASON_CHARS)}…` : said)

export const stillOld = (version: string | null): string => `its update ran, but the copy in use is still ${version ?? 'not readable'}`

function saidIn(output: string): string | null {
  const said = stripVTControlCharacters(output)
    .split(/\r?\n/)
    .map((line) => line.replace(/^[^\p{L}\p{N}]+/u, '').replace(/^Error: /, '').trim())
    .filter((line) => line && !/^npm (?:warn|notice)\b/.test(line))
    .join(' ')
  return short(said) || null
}

export async function updateItself(o: {
  launch: ToolLaunch
  run: UpdateRun
  version: () => Promise<string | null>
  failedAnyway?: RegExp
}): Promise<string | null> {
  const before = await o.version()
  const ran = await o.run(o.launch)
  const after = await o.version()
  if (after && after !== before) return null
  const failed = short(o.failedAnyway?.exec(stripVTControlCharacters(ran.out))?.[0] ?? '')
  if (ran.code === 0 && !failed && (after || !before)) return null
  return failed || (saidIn(ran.err) ?? saidIn(ran.out) ?? (ran.code === null ? 'its update ended, and Centralu could not see how' : `its update ended with exit code ${ran.code}`))
}
