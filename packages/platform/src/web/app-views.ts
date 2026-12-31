import type { AppToolResult, AppViewsPort } from '../ports/index.js'
import { isAppToolResult } from '../app-tool-result.js'
import type { RpcClient } from './rpc-client.js'

const UNREADABLE = 'The mini app answered with a result this window cannot read'

const readable = (result: unknown, otherwise: string): AppToolResult =>
  isAppToolResult(result) ? result : { content: [{ type: 'text', text: otherwise }], isError: true }

export function appViews(rpc: RpcClient): AppViewsPort {
  return {
    callTool: async (appId, tool, args, from) => {
      const answer = await rpc.call('miniapps.invoke', { appId, name: tool, args, projectId: from?.projectId ?? null, instanceId: from?.instanceId })
      return readable(answer.result, answer.text || UNREADABLE)
    },
    openView: async (appId, projectId, openKey, recover = false) => {
      const params = { appId, projectId, lease: true }
      const view = recover && openKey
        ? await rpc.call('miniapps.recoverView', { ...params, openKey })
        : await rpc.call('miniapps.openView', { ...params, ...(openKey ? { openKey } : {}) })
      return { ...view, toolResult: readable(view.toolResult, UNREADABLE) }
    },
    reopenInlineView: async (sessionId, callId) => {
      const { toolResult, ...view } = await rpc.call('miniapps.inlineReopen', { sessionId, callId })
      return { ...view, ...(isAppToolResult(toolResult) ? { toolResult } : {}) }
    },
  }
}
