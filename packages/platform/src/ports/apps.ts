import type {
  AppReach,
  AppId,
  AppPermission,
  AppUsage,
  AppRun,
  AppVersions,
  ExternalAppInfo,
} from '@cc/protocol/client'
import type { MachineRef } from './common.js'

export type AppViewFrame = {
  url: string
  allow: string
  sandbox: {
    csp: { connectDomains: string[]; resourceDomains: string[]; frameDomains: string[]; baseUriDomains: string[] }
    permissions: Record<string, object>
  }
}

export type AppCallOrigin = { projectId?: string | null; instanceId?: string }

export type AppToolResult = {
  content: Record<string, unknown>[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
  _meta?: Record<string, unknown>
}

export type AppHomeView = {
  instanceId: string
  tool: string
  resourceUri: string
  toolInput: Record<string, unknown>
  toolResult: AppToolResult
  runId: string
}

export type InlineViewReopened = {
  instanceId: string
  appId: AppId
  projectId: string | null
  tool: string
  toolInput: Record<string, unknown>
  toolResult?: AppToolResult
  cancelled?: string
}

export type InlineViewKept = {
  callId: string
  appId: AppId
  projectId: string | null
  tool: string
  kept: boolean
  instanceId: string | null
}

export type AppResourceResult = { contents: ({ uri: string } & Record<string, unknown>)[] } & Record<string, unknown>

export interface AppsPort {
  viewFrame(appId: AppId, instanceId: string, opts: { projectId?: string | null; hostOrigin: string }): Promise<AppViewFrame>
  callTool(appId: AppId, tool: string, args: Record<string, unknown>, from?: AppCallOrigin): Promise<AppToolResult>
  readResource(appId: AppId, uri: string, from?: AppCallOrigin): Promise<AppResourceResult>
  list(): Promise<ExternalAppInfo[]>
  openView(appId: AppId, projectId: string | null, machine?: string, openKey?: string, recover?: boolean): Promise<AppHomeView>
  closeView(instanceId: string): Promise<void>
  holdViews(instanceIds: string[]): Promise<string[]>
  sendViewMessage(sessionId: string, instanceId: string, text: string): Promise<void>
  reopenInlineView(sessionId: string, callId: string): Promise<InlineViewReopened>
  inlineViews(sessionId: string): Promise<InlineViewKept[]>
  restart(appId: AppId, projectId: string | null, machine?: MachineRef): Promise<void>
  runs(appId: AppId, projectId: string | null, limit?: number, machine?: MachineRef): Promise<AppRun[]>
  remove(appId: AppId, projectId: string | null, machine?: MachineRef): Promise<void>
  reach(sessionId: string, appId: AppId, projectId: string | null): Promise<AppReach>
  permissions(appId: AppId, projectId: string | null, machine?: MachineRef): Promise<AppPermission[]>
  forgetPermission(appId: AppId, projectId: string | null, capability: string, machine?: MachineRef): Promise<void>
  usage(appId: AppId, projectId: string | null, machine?: MachineRef): Promise<AppUsage>
  setSecret(appId: AppId, projectId: string | null, name: string, value: string | null, machine?: MachineRef): Promise<void>
  setOff(appId: AppId, projectId: string, off: boolean): Promise<void>
  versions(appId: AppId, projectId: string | null, machine?: MachineRef): Promise<AppVersions>
  restoreVersion(appId: AppId, projectId: string | null, id: string, machine?: MachineRef): Promise<ExternalAppInfo>
}
