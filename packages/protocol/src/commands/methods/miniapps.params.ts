import { z } from 'zod'
import { AppId, ProjectId } from '../../entities.js'

export const miniappsParams = {
  'miniapps.setUsedIn': z.object({ miniappId: AppId, projectId: ProjectId, projects: z.array(ProjectId) }),
} as const
