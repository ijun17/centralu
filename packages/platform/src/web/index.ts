import { defaultCapabilities } from '../capabilities.js'
import { rpcMethodNames } from '@cc/protocol/client'
import type { AlertKind, Platform, PlatformCapabilities, SystemPort, Unsubscribe } from '../ports/index.js'
import { appViews } from './app-views.js'
import { desktopFiles, type NativeFiles } from './desktop-files.js'
import { hostCalls } from './host-calls.js'
import { RpcClient } from './rpc-client.js'

export type WebPlatformOptions = {
  onEndpointChange?: (cb: (info: { port: number; token: string } | null) => void) => Unsubscribe
  hostUrl?: string
  token: string
  WebSocketImpl?: typeof WebSocket
  devTabKey?: () => string | null
  nativeFiles?: NativeFiles
  capabilities?: Partial<PlatformCapabilities>
  onRpcClient?: (rpc: RpcClient) => void
}

let askedNotifications = false

async function notificationRefusal(): Promise<string | null> {
  if (typeof Notification === 'undefined') return 'This browser has no notifications — use the desktop app'
  if (Notification.permission === 'default' && !askedNotifications) {
    askedNotifications = true
    await Promise.resolve(Notification.requestPermission()).catch(() => 'default')
  }
  if (Notification.permission === 'granted') return null
  return Notification.permission === 'denied'
    ? "Notifications are blocked for this page — allow them in the browser's site settings"
    : "Notifications are not allowed for this page yet — allow them in the browser's site settings"
}

class WebSystemPort implements SystemPort {
  private warned = false

  async notify(title: string, body: string) {
    const reason = await notificationRefusal()
    if (reason === null) {
      new Notification(title, { body })
      return
    }
    if (this.warned) return
    this.warned = true
    throw new Error(reason)
  }
  async alert(_kind: AlertKind, _sound: boolean) {}
  async setBadge(_count: number) {}
  async windowAction(): Promise<void> {
    throw new Error('A browser tab has no app window to minimize, maximize or close')
  }
  async startWindowDrag(): Promise<void> {}
  async setWindowAppearance(): Promise<void> {}

  async pickDirectory(): Promise<string | null> {
    return window.prompt('Enter the full path of the project directory', '')
  }
  async pickFile(opts: { title: string; extensions: string[] }): Promise<string | null> {
    return window.prompt(`${opts.title} — enter the full path (${opts.extensions.map((e) => `.${e}`).join(', ')})`, '')
  }
  async openInIde(_path: string, _line?: number) {
    throw new Error('A browser cannot open an IDE — use the desktop app')
  }
  async openUrl(url: string) {
    const tab = window.open(url, '_blank')
    if (!tab) throw new Error('The browser blocked the new tab — allow pop-ups for this page')
    tab.opener = null
  }
}

export function createWebPlatform(opts: WebPlatformOptions): Platform {
  const url = new URL(opts.hostUrl ?? 'ws://127.0.0.1:5175')
  const rpc = new RpcClient({ url: url.toString(), token: opts.token, WebSocketImpl: opts.WebSocketImpl, ...(opts.devTabKey ? { devTabKey: opts.devTabKey } : {}) })
  opts.onRpcClient?.(rpc)
  rpc.connect()

  const unsubscribeEndpoint = opts.onEndpointChange?.((next) => {
    if (next) rpc.updateEndpoint(`ws://127.0.0.1:${next.port}`, next.token)
    else rpc.waitForEndpoint()
  })

  return {
    ...hostCalls(rpcMethodNames, rpc),
    system: new WebSystemPort(),
    events: {
      subscribe: (handler) => rpc.onEvent(handler),
      onConnectionChange: (handler) => rpc.onConnectionChange(handler),
      onTerminalOutput: (handler) => rpc.onTerminalOutput(handler),
      onTerminalExit: (handler) => rpc.onTerminalExit(handler),
      listeners: () => rpc.listenerCounts(),
    },
    appViews: appViews(rpc),
    desktopFiles: desktopFiles(rpc, opts.nativeFiles),
    capabilities: defaultCapabilities(opts.capabilities),
    async dispose() {
      unsubscribeEndpoint?.()
      rpc.close()
    },
  }
}

export { RpcClient }
