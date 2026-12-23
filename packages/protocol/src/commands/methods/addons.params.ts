import { z } from 'zod'
import { AppId, ProjectId } from '../../entities.js'

export const addonsParams = {
  'addons.setUsedIn': z.object({ addonId: AppId, projectId: ProjectId, projects: z.array(ProjectId) }),
} as const
