import { listedProject } from './listed-project.js'
import { projectNamed } from './project-lookup.js'
import { matchProjects } from './project-match.js'
import { ProjectRegistry } from './project-registry.js'
import type { ProjectRegistryHost, SessionProjects } from './port.js'

/** The helpers projects' wire() hands the core, for a test outside the module that builds a host without the manager */
export const PROJECT_HELPERS: Pick<SessionProjects, 'listedProject' | 'projectNamed' | 'matchProjects'> = { listedProject, projectNamed, matchProjects }

/** The registry over a test's host, as the manager's (its project-trust gate, #2159) */
export const registryOver = (host: ProjectRegistryHost): SessionProjects['registry'] => new ProjectRegistry(host)
