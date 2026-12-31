import type { AppId, RpcResult } from '@cc/protocol/client'

export type AppViewFrame = RpcResult<'miniapps.viewFrame'>

export type AppCallOrigin = { projectId?: string | null; instanceId?: string }

export type AppToolResult = {
  content: Record<string, unknown>[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
  _meta?: Record<string, unknown>
}

export type AppHomeView = Omit<RpcResult<'miniapps.openView'>, 'toolResult'> & { toolResult: AppToolResult }

export type InlineViewReopened = Omit<RpcResult<'miniapps.inlineReopen'>, 'toolResult'> & { toolResult?: AppToolResult }

export interface AppViewsPort {
  callTool(appId: AppId, tool: string, args: Record<string, unknown>, from?: AppCallOrigin): Promise<AppToolResult>
  openView(appId: AppId, projectId: string | null, openKey?: string, recover?: boolean): Promise<AppHomeView>
  reopenInlineView(sessionId: string, callId: string): Promise<InlineViewReopened>
}
