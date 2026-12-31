import { z } from 'zod'
import { AppId, ProjectId, SECRET_VALUE_MAX_CHARS, SessionId } from '../../entities.js'
import { machineParam } from '../machine-fields.js'

export const appsParams = {
  'miniapps.viewFrame': z.object({
    appId: AppId,
    projectId: ProjectId.nullable().default(null),
    instanceId: z.string(),
    hostOrigin: z.string(),
  }),
  'miniapps.viewDocument': z.object({ instanceId: z.string() }),
  'miniapps.openView': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    lease: z.boolean().optional(),
    openKey: z.string().uuid().optional(),
  }),
  'miniapps.closeView': z.object({ instanceId: z.string() }),
  'miniapps.recoverView': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    lease: z.boolean().optional(),
    openKey: z.string().uuid(),
  }),
  'miniapps.holdViews': z.object({ instanceIds: z.array(z.string()).max(1000) }),
  'miniapps.inlineReopen': z.object({ sessionId: SessionId, callId: z.string() }),
  'miniapps.inlineViews': z.object({ sessionId: SessionId }),
  'miniapps.viewMessage': z.object({
    sessionId: SessionId,
    instanceId: z.string(),
    text: z.string().min(1).max(64_000),
  }),
  'miniapps.readResource': z.object({
    appId: AppId,
    projectId: ProjectId.nullable().default(null),
    uri: z.string(),
    instanceId: z.string().optional(),
  }),
  'miniapps.invoke': z.object({
    appId: AppId,
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
    projectId: ProjectId.nullable().optional(),
    instanceId: z.string().optional(),
  }),
  'miniapps.list': z.object({ ...machineParam }),
  'miniapps.runs': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    limit: z.number().int().min(1).max(500).default(100),
  }),
  'miniapps.restart': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'miniapps.remove': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'miniapps.errors': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'miniapps.reach': z.object({ sessionId: SessionId, appId: AppId, projectId: ProjectId.nullable() }),
  'miniapps.permissions': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'miniapps.forgetPermission': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    capability: z.string(),
  }),
  'miniapps.usage': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'miniapps.check': z.object({ appId: AppId, projectId: ProjectId.nullable() }),
  'miniapps.setOff': z.object({ appId: AppId, projectId: ProjectId, off: z.boolean() }),
  'miniapps.setUsedIn': z.object({ miniappId: AppId, projectId: ProjectId, projects: z.array(ProjectId) }),
  'miniapps.setSecret': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    name: z.string(),
    value: z
      .string()
      .max(SECRET_VALUE_MAX_CHARS)
      .nullable(),
  }),
  'miniapps.versions': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'miniapps.restoreVersion': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    id: z.string(),
  }),
} as const
