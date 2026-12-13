export type AlertKind = 'approval' | 'error' | 'done' | 'all_done'

export type WindowAction = 'minimize' | 'toggleMaximize' | 'close'

export interface SystemPort {
  notify(title: string, body: string): Promise<void>
  alert(kind: AlertKind, sound: boolean): Promise<void>
  setBadge(count: number): Promise<void>
  windowAction(action: WindowAction): Promise<void>
  openInIde(path: string, line?: number): Promise<void>
  openUrl(url: string): Promise<void>
  pickDirectory(): Promise<string | null>
  pickFile(opts: { title: string; extensions: string[] }): Promise<string | null>
  startWindowDrag(): Promise<void>
  setWindowAppearance(scheme: 'dark' | 'light' | null, background: string): Promise<void>
}

export type PlatformCapabilities = {
  windowControlsInset: number
  shortcutKeys: ShortcutKeys
  fileManagerName: string
  windowControls: boolean
  servesHost: boolean
  frameDragEndInPage: boolean
}

export type ShortcutKeys = {
  mod: string
  alt: string
  join: string
}
