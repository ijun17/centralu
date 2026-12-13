import { execText, type ProbeOptions } from './os/exec.js'
import { toolLaunch } from './tool-launch.js'

export function execTool(name: string, args: readonly string[], options: Pick<ProbeOptions, 'timeoutMs' | 'maxBuffer' | 'input'>): Promise<{ stdout: string; stderr: string }> {
  const launch = toolLaunch(name)
  return execText(launch.command, [...launch.args, ...args], { ...options, name })
}
