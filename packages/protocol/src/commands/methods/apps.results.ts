import { z } from 'zod'
import { AppReach } from '../../app-drag.js'
import { mergedList } from '../../machines.js'
import {
  AppErrorBundle,
  AppId,
  AppRun,
  AppUsage,
  AppVersions,
  MiniappInfo,
} from '../../entities.js'

const AppHomeViewResult = z.object({
  instanceId: z.string(),
  tool: z.string(),
  resourceUri: z.string(),
  toolInput: z.record(z.string(), z.unknown()),
  toolResult: z.looseObject({ content: z.array(z.record(z.string(), z.unknown())) }),
  runId: z.string(),
})

export const appsResults = {
  'miniapps.viewFrame': z.object({
    url: z.string(),
    allow: z.string(),
    sandbox: z.object({
      csp: z.object({
        connectDomains: z.array(z.string()),
        resourceDomains: z.array(z.string()),
        frameDomains: z.array(z.string()),
        baseUriDomains: z.array(z.string()),
      }),
      permissions: z.record(z.string(), z.object({})),
    }),
  }),
  'miniapps.viewDocument': z.object({
    appId: AppId,
    projectId: z.string().nullable(),
    uri: z.string(),
    origin: z.enum(['opaque', 'app']),
    resource: z.looseObject({ contents: z.array(z.unknown()) }),
  }),
  'miniapps.openView': AppHomeViewResult,
  'miniapps.closeView': z.object({ ok: z.literal(true) }),
  'miniapps.recoverView': AppHomeViewResult,
  'miniapps.holdViews': z.object({ missing: z.array(z.string()) }),
  'miniapps.inlineReopen': z.object({
    instanceId: z.string(),
    appId: AppId,
    projectId: z.string().nullable(),
    tool: z.string(),
    toolInput: z.record(z.string(), z.unknown()),
    toolResult: z.looseObject({ content: z.array(z.unknown()) }).optional(),
    cancelled: z.string().optional(),
  }),
  'miniapps.inlineViews': z.array(
    z.object({
      callId: z.string(),
      appId: AppId,
      projectId: z.string().nullable(),
      tool: z.string(),
      kept: z.boolean(),
      instanceId: z.string().nullable(),
    }),
  ),
  'miniapps.viewMessage': z.object({ ok: z.literal(true) }),
  'miniapps.readResource': z.looseObject({ contents: z.array(z.looseObject({ uri: z.string() })) }),
  'miniapps.invoke': z.object({
    text: z.string(),
    isError: z.boolean().optional(),
    status: z.enum(['ok', 'error', 'cancelled', 'rejected']).optional(),
    runId: z.string().optional(),
    result: z.unknown().optional(),
  }),
  'miniapps.list': mergedList(MiniappInfo),
  'miniapps.runs': z.array(AppRun),
  'miniapps.tools': z.object({ tools: z.array(z.object({ name: z.string(), title: z.string().nullable().default(null), description: z.string().nullable().default(null) })) }),
  'miniapps.restart': z.object({ ok: z.literal(true) }),
  'miniapps.errors': z.object({ latest: AppErrorBundle.nullable(), recent: z.array(AppErrorBundle) }),
  'miniapps.reach': AppReach,
  'miniapps.usage': AppUsage,
  'miniapps.check': z.object({
    ok: z.boolean(),
    text: z.string(),
    findings: z.array(
      z.object({ level: z.enum(['problem', 'warning']), where: z.string(), message: z.string() }),
    ),
  }),
  'miniapps.setOff': z.object({ ok: z.literal(true) }),
  'miniapps.setUsedIn': z.object({ ok: z.literal(true) }),
  'miniapps.setSecret': z.object({ ok: z.literal(true) }),
  'miniapps.versions': AppVersions,
  'miniapps.restoreVersion': MiniappInfo,
} as const
