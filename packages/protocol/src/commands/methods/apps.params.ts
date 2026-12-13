import { z } from 'zod'
import { AppId, ProjectId, SECRET_VALUE_MAX_CHARS, SessionId } from '../../entities.js'
import { machineParam } from '../machine-fields.js'

export const appsParams = {
  'apps.viewFrame': z.object({
    appId: AppId,
    projectId: ProjectId.nullable().default(null),
    instanceId: z.string(),
    hostOrigin: z.string(),
  }),
  'apps.viewDocument': z.object({ instanceId: z.string() }),
  'apps.openView': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    lease: z.boolean().optional(),
    openKey: z.string().uuid().optional(),
  }),
  'apps.closeView': z.object({ instanceId: z.string() }),
  'apps.recoverView': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    lease: z.boolean().optional(),
    openKey: z.string().uuid(),
  }),
  'apps.holdViews': z.object({ instanceIds: z.array(z.string()).max(1000) }),
  'apps.inlineReopen': z.object({ sessionId: SessionId, callId: z.string() }),
  'apps.inlineViews': z.object({ sessionId: SessionId }),
  'apps.viewMessage': z.object({
    sessionId: SessionId,
    instanceId: z.string(),
    text: z.string().min(1).max(64_000),
  }),
  'apps.readResource': z.object({
    appId: AppId,
    projectId: ProjectId.nullable().default(null),
    uri: z.string(),
    instanceId: z.string().optional(),
  }),
  'apps.invoke': z.object({
    appId: AppId,
    name: z.string(),
    args: z.record(z.string(), z.unknown()),
    projectId: ProjectId.nullable().optional(),
    instanceId: z.string().optional(),
  }),
  'apps.list': z.object({ ...machineParam }),
  'apps.runs': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    limit: z.number().int().min(1).max(500).default(100),
  }),
  'apps.restart': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'apps.remove': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'apps.errors': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'apps.reach': z.object({ sessionId: SessionId, appId: AppId, projectId: ProjectId.nullable() }),
  'apps.permissions': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'apps.forgetPermission': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    capability: z.string(),
  }),
  'apps.usage': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'apps.check': z.object({ appId: AppId, projectId: ProjectId.nullable() }),
  'apps.setOff': z.object({ appId: AppId, projectId: ProjectId, off: z.boolean() }),
  'apps.setSecret': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    name: z.string(),
    value: z
      .string()
      .max(SECRET_VALUE_MAX_CHARS)
      .nullable(),
  }),
  'apps.versions': z.object({ appId: AppId, projectId: ProjectId.nullable(), ...machineParam }),
  'apps.restoreVersion': z.object({
    appId: AppId,
    projectId: ProjectId.nullable(),
    ...machineParam,
    id: z.string(),
  }),
} as const
