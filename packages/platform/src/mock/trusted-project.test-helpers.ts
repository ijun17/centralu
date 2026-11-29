import type { ProjectInfo } from '@cc/protocol'
import type { MachineRef } from '../ports/common.js'
import type { ProjectPort } from '../ports/projects.js'

/** A project a test starts sessions in, trusted at setup: neither the host nor the mock starts one in an untrusted project (#2643) */
export async function trustedProject(projects: Pick<ProjectPort, 'add' | 'setTrusted'>, path: string, machine?: MachineRef): Promise<ProjectInfo> {
  const p = await projects.add(path, machine)
  await projects.setTrusted(p.id, true)
  return { ...p, trusted: true }
}
