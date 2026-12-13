import type { ProjectInfo } from '@cc/protocol'
import type { TestHost } from '../test-host.js'

type Rpc = (method: string, params: unknown) => Promise<unknown>

export async function trustedProject(via: Rpc | Pick<TestHost, 'projects'>, path: string): Promise<ProjectInfo> {
  if (typeof via === 'function') {
    const p = (await via('projects.add', { path })) as ProjectInfo
    await via('projects.setTrusted', { projectId: p.id, trusted: true })
    return { ...p, trusted: true }
  }
  const p = await via.projects.creation.addProject(path)
  await via.projects.registry.setProjectTrusted(p.id, true)
  return { ...p, trusted: true }
}
