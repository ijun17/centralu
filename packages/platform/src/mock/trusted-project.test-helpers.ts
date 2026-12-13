import type { ProjectInfo } from '@cc/protocol'
import type { MachineRef } from '../ports/common.js'
import type { ProjectPort } from '../ports/projects.js'

export async function trustedProject(projects: Pick<ProjectPort, 'add' | 'setTrusted'>, path: string, machine?: MachineRef): Promise<ProjectInfo> {
  const p = await projects.add(path, machine)
  await projects.setTrusted(p.id, true)
  return { ...p, trusted: true }
}
