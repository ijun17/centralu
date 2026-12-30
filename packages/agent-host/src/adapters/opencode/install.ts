import { whichTool } from '../../env-path.js'
import { realOs } from '../../os/real.js'
import { launchFor, type ToolLaunch } from '../../tool-launch.js'
import { installedCli, needsNewer } from '../core/installed-cli.js'

const OLDEST = '2.6.7'

export function findOpenCode(env: NodeJS.ProcessEnv = process.env): ToolLaunch | null {
  const path = whichTool('opencode', env)
  return path ? launchFor(path) : null
}

export const installedOpenCode = () => installedCli(findOpenCode(), (said) => /(\d+\.\d+\.\d+\S*)$/.exec(said)?.[1] ?? null, realOs())

export function unsupported(version: string): string | null {
  const step = version.startsWith('1.')
    ? 'npm uninstall -g opencode-ai\nnpm i -g @opencode/cli\nYour conversations come along. What you do in OpenCode 2 does not come back to version 1.'
    : 'opencode upgrade'
  return needsNewer('OpenCode', OLDEST, version, `Run in a terminal:\n${step}`)
}
