import { ANY_FILE_MANAGER, MAC_SHORTCUT_KEYS, badgeCount } from '../capabilities.js'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { AlertKind, Platform, RelaunchCheck, RelaunchPort, ShortcutKeys, SystemPort, WindowAction } from '../ports/index.js'
import type { HostBuild } from '@cc/protocol/client'
import { isRecord, type StoreWork, storeWorkOf } from '@cc/protocol/client'
import { createWebPlatform } from '../web/index.js'
import { asError, rethrowAsError, toError } from './to-error.js'
import type { ShellStart } from './switch-plan.js'

export { keepRunningThenQuit } from './keep-running.js'

export {
  autoRestart,
  buildBar,
  restartPlan,
  shellBarText,
  type BuildBar,
  type RestartPlan,
  type ShellStart,
} from './switch-plan.js'

type HostInfo = { port: number; token: string }

export type { StoreWork }

type HostStatus =
  | { state: 'starting' }
  | { state: 'ready'; port: number; token: string }
  | { state: 'restarting'; attempt: number }
  | { state: 'failed'; message: string }

const isHostStatus = (p: unknown): p is HostStatus => isRecord(p) && typeof p.state === 'string'

function listenHostStatus(cb: (status: HostStatus) => void): Promise<() => void> {
  return listen<unknown>('host-status', (e) => {
    const p = e.payload
    if (isHostStatus(p)) cb(p)
  })
}

export function onHostStatus(cb: (status: HostStatus) => void): () => void {
  const un = listenHostStatus(cb)
  return () => void un.then((f) => f()).catch(() => {})
}

async function waitForHost(timeoutMs = 30_000, onStoreWork: (work: StoreWork | null) => void = () => {}): Promise<HostInfo> {
  return new Promise<HostInfo>((resolve, reject) => {
    let done = false
    const stop = () => {
      done = true
      clearTimeout(timer)
      clearInterval(poll)
      void unlisten.then((f) => f()).catch(() => {})
    }
    const finish = (info: HostInfo) => {
      if (done) return
      stop()
      resolve(info)
    }
    const fail = (message: string) => {
      if (done) return
      stop()
      reject(new Error(message))
    }

    const expire = () => {
      void invoke<string | null>('host_error')
        .catch(() => null)
        .then((err) => fail(err ?? 'agent-host did not become ready in time'))
    }
    let timer = setTimeout(expire, timeoutMs)
    const waitAnew = () => {
      clearTimeout(timer)
      timer = setTimeout(expire, timeoutMs)
    }
    let starts = 0
    let saidWork: string | undefined

    const unlisten = listenHostStatus((p) => {
      if (p.state === 'ready') finish({ port: p.port, token: p.token })
      else if (p.state === 'failed') fail(p.message)
      else if (p.state === 'starting' && !done && ++starts === 1) waitAnew()
    })

    const check = () => {
      void invoke<HostInfo | null>('host_info')
        .then((info) => info?.token && finish(info))
        .catch(() => {})
      void invoke<string | null>('host_error')
        .then((err) => err && fail(err))
        .catch(() => {})
      void invoke<unknown>('host_store_work')
        .then((w) => {
          if (done) return
          const work = storeWorkOf(w)
          const key = JSON.stringify(work)
          if (key !== saidWork) onStoreWork(work)
          saidWork = key
          if (work) waitAnew()
        })
        .catch(() => {})
    }
    check()

    const poll = setInterval(check, 400)
  })
}

export async function restartHost(): Promise<boolean> {
  return invoke<boolean>('restart_host').catch(rethrowAsError)
}

export async function quitApp(): Promise<void> {
  await invoke('quit_app').catch(rethrowAsError)
}

export function listenForQuit(): (ask: (() => void) | null) => void {
  let ask: (() => void) | null = null
  void listen('quit-requested', () => {
    if (ask) ask()
    else void quitApp().catch((e: Error) => console.error('Could not quit:', e.message))
  })
  return (next) => {
    ask = next
  }
}

export type BuildSource = Omit<HostBuild, 'protocolVersion'> & {
  protocolVersion?: number
  builtAt?: string
  hostDir?: string
}

export type ShellHostBuild = {
  mode: 'keeper' | 'direct' | 'serve'
  app?: BuildSource
  host?: BuildSource
  sameBuild?: boolean
  keeper?: BuildSource
  keeperSameBuild?: boolean
  background?: boolean
  stopsForUpdate?: boolean
  busy?: boolean
  shell?: ShellStart
}

export type FirstScreenSteps = { code: number; address: number; fonts: number; connected: number; lists: number }

export async function firstScreenShown(at: FirstScreenSteps): Promise<void> {
  const now = performance.now()
  const ago = [0, at.code, at.address, at.fonts, at.connected, at.lists].map((ms) => Math.max(0, Math.round(now - ms)))
  await invoke('first_screen_shown', { ago }).catch(() => {})
}

export async function hostBuild(): Promise<ShellHostBuild> {
  return invoke<ShellHostBuild>('host_build').catch(rethrowAsError)
}

const isHostBuild = (p: unknown): p is ShellHostBuild => isRecord(p) && typeof p.mode === 'string'

function listenHostBuild(cb: (b: ShellHostBuild) => void): Promise<() => void> {
  return listen<unknown>('host-build', (e) => {
    const p = e.payload
    if (isHostBuild(p)) cb(p)
  })
}

export function watchHostBuild(cb: (b: ShellHostBuild) => void, onAskFailed?: () => void): () => void {
  let stopped = false
  let heard = false
  const un = listenHostBuild((b) => {
    if (stopped) return
    heard = true
    cb(b)
  })
  void un
    .then(() => hostBuild())
    .then(
      (b) => !stopped && !heard && cb(b),
      () => !stopped && !heard && onAskFailed?.(),
    )
  return () => {
    stopped = true
    void un.then((f) => f()).catch(() => {})
  }
}

export async function quitAndStopAgents(): Promise<void> {
  await invoke('quit_and_stop_agents').catch(rethrowAsError)
}

export async function restartKeeper(): Promise<void> {
  await invoke('restart_keeper').catch(rethrowAsError)
}

export class TauriSystemPort implements SystemPort {
  private granted: boolean | null = null

  private warned = false

  async notify(title: string, body: string): Promise<void> {
    if (this.granted === null) {
      this.granted = await asError(async () => (await isPermissionGranted()) || (await requestPermission()) === 'granted')
    }
    if (!this.granted) {
      if (this.warned) return
      this.warned = true
      throw new Error('Notifications are turned off — enable them for Centralu in System Settings')
    }
    await asError(() => sendNotification({ title, body }))
  }

  async alert(kind: AlertKind, sound: boolean): Promise<void> {
    await invoke('alert', { kind, sound }).catch(rethrowAsError)
  }

  async setBadge(count: number): Promise<void> {
    await invoke('set_badge', { count: badgeCount(count) }).catch(rethrowAsError)
  }

  async windowAction(action: WindowAction): Promise<void> {
    const w = getCurrentWindow()
    if (action === 'minimize') await w.minimize().catch(rethrowAsError)
    else if (action === 'toggleMaximize') await w.toggleMaximize().catch(rethrowAsError)
    else await w.close().catch(rethrowAsError)
  }

  async openInIde(path: string, line?: number): Promise<void> {
    await invoke('open_in_ide', { path, line }).catch(rethrowAsError)
  }

  async openUrl(url: string): Promise<void> {
    await invoke('plugin:opener|open_url', { url }).catch(rethrowAsError)
  }

  async pickDirectory(): Promise<string | null> {
    return pickDirectory()
  }

  async pickFile(opts: { title: string; extensions: string[] }): Promise<string | null> {
    const picked = await asError(() =>
      openDialog({ directory: false, multiple: false, title: opts.title, filters: [{ name: opts.title, extensions: opts.extensions }] }),
    )
    return typeof picked === 'string' ? picked : null
  }

  async startWindowDrag(): Promise<void> {
    await asError(() => getCurrentWindow().startDragging())
  }

  async setWindowAppearance(scheme: 'dark' | 'light' | null, background: string): Promise<void> {
    await asError(async () => {
      const win = getCurrentWindow()
      await win.setTheme(scheme)
      const rgb = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(background)
      if (rgb) await win.setBackgroundColor([Number(rgb[1]), Number(rgb[2]), Number(rgb[3])])
    })
  }
}

export async function focusWindow(): Promise<void> {
  await invoke('focus_window').catch(rethrowAsError)
}

export async function pickDirectory(): Promise<string | null> {
  const picked = await asError(() => openDialog({ directory: true, multiple: false, title: 'Choose project directory' }))
  return typeof picked === 'string' ? picked : null
}

export function tauriRelaunchPort(): RelaunchPort {
  return {
    check: () => invoke<RelaunchCheck>('relaunch_info').catch((e: unknown) => ({ ready: false, reason: toError(e).message })),
    relaunch: () => invoke<void>('apply_update_relaunch').catch(rethrowAsError),
    watchBusy: (cb) =>
      watchHostBuild(
        (b) => cb(typeof b.busy === 'boolean' ? b.busy : null),
        () => cb(null),
      ),
  }
}

export type TauriPlatform = Platform

async function followEndpoint(): Promise<{
  onEndpointChange: (cb: (info: HostInfo | null) => void) => () => void
  stop: () => void
}> {
  let latest: HostInfo | null | undefined
  let forward: ((info: HostInfo | null) => void) | null = null
  let stopped = false
  const un = await listenHostStatus((p) => {
    if (stopped) return
    latest = p.state === 'ready' ? { port: p.port, token: p.token } : null
    forward?.(latest)
  }).catch(() => () => {})
  const stop = () => {
    if (stopped) return
    stopped = true
    forward = null
    un()
  }
  return {
    onEndpointChange: (cb) => {
      forward = cb
      if (latest !== undefined) cb(latest)
      return stop
    },
    stop,
  }
}

export async function createTauriPlatform({ onStoreWork }: { onStoreWork?: (work: StoreWork | null) => void } = {}): Promise<TauriPlatform> {
  const endpoint = await followEndpoint()
  try {
    return await createOnHost(endpoint.onEndpointChange, onStoreWork)
  } catch (e) {
    endpoint.stop()
    throw e
  }
}

async function createOnHost(onEndpointChange: (cb: (info: HostInfo | null) => void) => () => void, onStoreWork?: (work: StoreWork | null) => void): Promise<TauriPlatform> {
  const [{ port, token }, windowControlsInset, shortcutKeys, fileManagerName, windowControls] = await Promise.all([
    waitForHost(undefined, onStoreWork),
    invoke<number>('window_controls_inset').catch(() => 0),
    invoke<ShortcutKeys>('shortcut_keys').catch((): ShortcutKeys => MAC_SHORTCUT_KEYS),
    invoke<string>('file_manager_name').catch(() => ANY_FILE_MANAGER),
    invoke<boolean>('window_controls_drawn').catch(() => false),
  ])

  const mode = await hostBuild()
    .then((b) => b.mode)
    .catch(() => 'direct' as const)
  const servesHost = mode === 'serve'

  const base = createWebPlatform({
    hostUrl: `ws://127.0.0.1:${port}`,
    token,
    capabilities: { windowControlsInset, shortcutKeys, fileManagerName, windowControls, servesHost },
    nativeFiles: {
      trash: (path) => invoke<void>('trash_path', { path }).catch(rethrowAsError),
      reveal: (path) => invoke<void>('reveal_path', { path }).catch(rethrowAsError),
      openReport: (path) => invoke<void>('open_report', { path }).catch(rethrowAsError),
    },
    onEndpointChange,
  })

  return {
    ...base,
    ...(mode === 'keeper'
      ? {
          background: {
            get: () => invoke<boolean>('background_mode').catch(rethrowAsError),
            set: (on: boolean) => invoke<boolean>('set_background_mode', { on }).catch(rethrowAsError),
          },
        }
      : {}),
    relaunch: tauriRelaunchPort(),
    system: new TauriSystemPort(),
  }
}

export type { HostStatus }
