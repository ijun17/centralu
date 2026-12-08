import type { ProjectInfo } from '@cc/protocol'
import type { SessionManager } from './manager.js'

type Rpc = (method: string, params: unknown) => Promise<unknown>

/**
 * A project a test starts sessions in: registered as a window registers one, through the test's RPC handler or its
 * manager, then trusted, as no session starts in an untrusted project (#2643). A test about an untrusted project
 * registers it as it is and says so.
 */
export async function trustedProject(via: Rpc | Pick<SessionManager, 'projectCreation' | 'projectRegistry'>, path: string): Promise<ProjectInfo> {
  if (typeof via === 'function') {
    const p = (await via('projects.add', { path })) as ProjectInfo
    await via('projects.setTrusted', { projectId: p.id, trusted: true })
    return { ...p, trusted: true }
  }
  const p = await via.projectCreation.addProject(path)
  await via.projectRegistry.setProjectTrusted(p.id, true)
  return { ...p, trusted: true }
}
