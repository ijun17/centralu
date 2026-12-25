import type { HostLogon } from '@cc/protocol'
import { elevatedFromGroups, elevationSource, logonFromGroups, type Platform, HOST_PLATFORM } from './os.js'
import { execText } from './os/exec.js'

type Probe = {
  platform?: Platform
  env?: Record<string, string | undefined>
  getuid?: (() => number) | undefined
  run?: (file: string, args: string[]) => Promise<string>
}

const LONGER_THAN_A_STORE_BLOCKS_THE_START_MS = 10 * 60_000

export type HostToken = { elevated: boolean | null; logon: HostLogon | null }

export function detectToken(o: Probe = {}): Promise<HostToken> {
  const source = elevationSource(o.platform ?? HOST_PLATFORM, o.env ?? process.env)
  if (source.kind === 'uid') {
    const getuid = 'getuid' in o ? o.getuid : process.getuid?.bind(process)
    return Promise.resolve({ elevated: getuid ? getuid() === 0 : null, logon: null })
  }
  const run =
    o.run ??
    (async (file: string, args: string[]) => (await execText(file, args, { timeoutMs: LONGER_THAN_A_STORE_BLOCKS_THE_START_MS })).stdout)
  return run(source.file, source.args).then(
    (out) => ({ elevated: elevatedFromGroups(out), logon: logonFromGroups(out) }),
    () => ({ elevated: null, logon: null }),
  )
}
