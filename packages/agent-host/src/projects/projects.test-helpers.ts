import { listedProject } from './listed-project.js'
import { projectNamed } from './project-lookup.js'
import { matchProjects } from './project-match.js'
import { ProjectRegistry } from './project-registry.js'
import type { ProjectRegistryHost, SessionProjects } from './port.js'
import type { HostApps } from '../apps/port.js'

export const PROJECT_HELPERS: Pick<SessionProjects, 'listedProject' | 'projectNamed' | 'matchProjects'> = { listedProject, projectNamed, matchProjects }

export const registryOver = (host: ProjectRegistryHost, apps: () => Pick<HostApps, 'atAdoptedFolder'>): SessionProjects['registry'] => new ProjectRegistry(host, apps, () => ({ workspace: () => { throw new Error('no workspace in this test') } }))
