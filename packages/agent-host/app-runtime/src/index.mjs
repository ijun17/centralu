import { serveStdio as sdkServeStdio } from '@modelcontextprotocol/server/stdio'

export { McpServer, inputRequired, acceptedContent } from '@modelcontextprotocol/server'
export { registerAppTool, registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
export { z } from 'zod'
export { centralu } from './centralu.mjs'

delete process.env.MallocSpaceEfficient

for (const k of ['log', 'info', 'debug']) console[k] = console.error.bind(console)

const APP = process.env.CENTRALU_MINIAPP_ID ?? process.env.CENTRALU_APP_ID ?? 'mini app'
const reported = new WeakSet()

export function serveStdio(factory, options = {}) {
  const guarded = (...a) => {
    try {
      return factory(...a)
    } catch (e) {
      console.error(`[${APP}] the server could not start — setting up the server threw (no tool can be called until this is fixed):`, e)
      if (e && typeof e === 'object') reported.add(e)
      throw e
    }
  }
  return sdkServeStdio(guarded, {
    ...options,
    onerror: (e) => {
      if (!reported.has(e)) console.error(`[${APP}] server error:`, e)
      options.onerror?.(e)
    },
  })
}
