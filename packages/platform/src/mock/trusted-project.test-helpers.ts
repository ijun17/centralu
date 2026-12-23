import type { ProjectInfo } from '@cc/protocol'
import type { HostCalls, MachineRef } from '../ports/index.js'

export async function trustedProject(projects: Pick<HostCalls['projects'], 'add' | 'setTrusted'>, path: string, machine?: MachineRef): Promise<ProjectInfo> {
  const p = await projects.add({ path, machine })
  await projects.setTrusted({ projectId: p.id, trusted: true })
  return { ...p, trusted: true }
}
