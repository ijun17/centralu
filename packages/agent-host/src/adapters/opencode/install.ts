import { whichTool } from '../../env-path.js'
import { launchFor, type ToolLaunch } from '../../tool-launch.js'

export function findOpenCode(env: NodeJS.ProcessEnv = process.env): ToolLaunch | null {
  const path = whichTool('opencode', env)
  return path ? launchFor(path) : null
}
