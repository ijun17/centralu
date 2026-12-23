import type { AppToolResult, AppViewsPort } from '../ports/index.js'
import { isAppToolResult } from '../app-tool-result.js'
import type { RpcClient } from './rpc-client.js'

const readable = (result: unknown, otherwise: string): AppToolResult =>
  isAppToolResult(result) ? result : { content: [{ type: 'text', text: otherwise }], isError: true }

export function appViews(rpc: RpcClient): AppViewsPort {
  return {
    callTool: async (appId, tool, args, from) => {
      const answer = await rpc.call('apps.invoke', { appId, name: tool, args, projectId: from?.projectId ?? null, instanceId: from?.instanceId })
      return readable(answer.result, answer.text)
    },
    openView: async (appId, projectId, machine, openKey, recover = false) => {
      const params = { appId, projectId, ...(machine ? { machine } : {}), lease: true }
      const view = recover && openKey
        ? await rpc.call('apps.recoverView', { ...params, openKey })
        : await rpc.call('apps.openView', { ...params, ...(openKey ? { openKey } : {}) })
      return { ...view, toolResult: readable(view.toolResult, 'The add-on answered with a result this window cannot read') }
    },
    reopenInlineView: async (sessionId, callId) => {
      const { toolResult, ...view } = await rpc.call('apps.inlineReopen', { sessionId, callId })
      return { ...view, ...(isAppToolResult(toolResult) ? { toolResult } : {}) }
    },
  }
}
