import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { appKeyOf } from '@cc/core'
import type { AppBridge, McpUiHostContext, McpUiStyles, McpUiTheme } from '@modelcontextprotocol/ext-apps/app-bridge'
import { errorMessage, APP_DRAG_NOTIFICATION, APP_VERSION, type AppId } from '@cc/protocol/client'
import type { AppToolResult, AppViewFrame } from '@cc/platform/ports'
import { usePlatform } from '../../app/PlatformProvider.js'
import { useStore } from '../../store/store.js'
import { viewReconnect } from '../../store/viewReconnect.js'
import { DragRelay } from './dragRelay.js'
import { pageZoom } from './frameZoom.js'
import { activeTheme, readHostStyles } from './hostStyles.js'
import { settlingHeight } from './settlingHeight.js'
import { BoundedText } from '../../components/BoundedText.jsx'
import { InlineConfirm } from '../../components/InlineConfirm.jsx'
import { useTextZoom } from '../../app/textZoom.js'

export type MiniappFrameTeardown = 'answered' | 'timeout' | 'failed' | 'not-connected'

export type MiniappFrameHandle = {
  teardown(): Promise<MiniappFrameTeardown>
}

export type MiniappFrameMessage = { role: 'user'; content: unknown[] }

export type MiniappFrameProps = {
  appId: AppId
  projectId?: string | null
  instanceId: string
  toolInput?: Record<string, unknown>
  toolResult?: AppToolResult
  toolCancelled?: string
  changeSignal?: number
  held?: boolean
  onMessage?: (message: MiniappFrameMessage) => void | boolean | Promise<void | boolean>
  fill?: boolean
  onFailed?: (message: string) => void
  loading?: ReactNode
  className?: string
}

export const CHANGED_NOTIFICATION = 'centralu/notifications/changed'

export const TEARDOWN_WAIT_MS = 1000

const MIN_HEIGHT = 24
const MAX_HEIGHT = 2000
const INITIAL_HEIGHT = 160

const PROXY_SANDBOX = 'allow-scripts allow-same-origin allow-forms'

const OPENABLE = /^(https?:|mailto:)/i

const CALL_HEARTBEAT_MS = 20_000

function keepAlive(bridge: AppBridge, token: string | number | undefined, beats: Set<ReturnType<typeof setInterval>>): () => void {
  if (token === undefined) return () => {}
  let progress = 0
  const t = setInterval(() => {
    progress += 1
    void bridge.notification({ method: 'notifications/progress', params: { progressToken: token, progress } }).catch(() => {})
  }, CALL_HEARTBEAT_MS)
  beats.add(t)
  return () => {
    clearInterval(t)
    beats.delete(t)
  }
}

function hostContext(scale: number, el: Element | null, filled: Element | null): McpUiHostContext {
  const { theme, variables, centralu } = readHostStyles(el)
  return {
    theme,
    platform: 'desktop',
    displayMode: 'inline',
    availableDisplayModes: ['inline'],
    containerDimensions: filled ? pageSize(filled, scale) : { maxHeight: MAX_HEIGHT },
    locale: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(Object.keys(variables).length ? { styles: { variables: variables as McpUiStyles } } : {}),
    centralu: { fontScale: scale, ...(Object.keys(centralu).length ? { variables: centralu } : {}) },
  }
}

function withScheme(url: string, theme: McpUiTheme): string {
  return `${url.split('#')[0]}#color-scheme=${theme}`
}

function pageSize(frame: Element, scale: number): McpUiHostContext['containerDimensions'] {
  const height = Math.floor(frame.clientHeight * pageZoom(scale))
  const width = Math.floor(frame.clientWidth * pageZoom(scale))
  return height > 0 && width > 0 ? { height, width } : { maxHeight: MAX_HEIGHT }
}

type Phase = 'loading' | 'reconnecting' | 'ready' | 'error' | 'closed'
type LinkAsk = { url: string; answer: (open: boolean) => void }

export const MiniappFrame = forwardRef<MiniappFrameHandle, MiniappFrameProps>(function MiniappFrame(
  { appId, projectId = null, instanceId, toolInput, toolResult, toolCancelled, changeSignal, held = false, onMessage, onFailed, fill = false, loading, className },
  ref,
) {
  const platform = usePlatform()
  const scale = useTextZoom()
  const heard = useStore((s) => s.externalAppChanges[appKeyOf(projectId, appId)])
  const heardBy = useStore((s) => s.externalAppChangedBy[appKeyOf(projectId, appId)] ?? null)
  const signal = changeSignal ?? heard
  const by = changeSignal === undefined ? heardBy : null
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const bridgeRef = useRef<AppBridge | null>(null)
  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState<string | null>(null)
  const [height, setHeight] = useState(INITIAL_HEIGHT)
  const [linkAsk, setLinkAsk] = useState<LinkAsk | null>(null)
  const [theme, setTheme] = useState<McpUiTheme>(activeTheme)
  const [themeRevision, setThemeRevision] = useState(0)
  useEffect(() => {
    const follow = () => {
      setTheme(activeTheme())
      setThemeRevision((n) => n + 1)
    }
    window.addEventListener('cc-themechange', follow)
    return () => window.removeEventListener('cc-themechange', follow)
  }, [])

  const onMessageRef = useRef(onMessage)
  onMessageRef.current = onMessage
  const onFailedRef = useRef(onFailed)
  onFailedRef.current = onFailed
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  const fillRef = useRef(fill)
  fillRef.current = fill
  const sent = useRef({ input: false, result: false, change: undefined as number | undefined })
  const beats = useRef(new Set<ReturnType<typeof setInterval>>())
  const changeRef = useRef(signal)
  changeRef.current = signal
  const hostResyncs = useStore((s) => s.hostResyncs)
  const loadedUrl = useRef<string | null>(null)
  const nextFrame = useRef<AppViewFrame | null>(null)
  const [reload, setReload] = useState(0)

  const linkAskRef = useRef<LinkAsk | null>(null)
  const settleLink = useCallback((open: boolean) => {
    const ask = linkAskRef.current
    linkAskRef.current = null
    setLinkAsk(null)
    ask?.answer(open)
  }, [])
  const askToOpen = useCallback(
    (url: string) =>
      new Promise<boolean>((resolve) => {
        linkAskRef.current?.answer(false)
        const ask = { url, answer: resolve }
        linkAskRef.current = ask
        setLinkAsk(ask)
      }),
    [],
  )

  useEffect(() => {
    const iframe = iframeRef.current
    if (!iframe) return
    let cancelled = false
    let bridge: AppBridge | null = null
    sent.current = { input: false, result: false, change: changeRef.current }
    setPhase('loading')
    setError(null)
    const known = nextFrame.current
    nextFrame.current = null

    void (async () => {
      const [{ AppBridge, PostMessageTransport }, frame] = await Promise.all([
        import('@modelcontextprotocol/ext-apps/app-bridge'),
        known ?? viewReconnect(platform, () => platform.miniapps.viewFrame({ appId, instanceId, projectId, hostOrigin: window.location.origin }), () => { if (!cancelled) setPhase('reconnecting') }),
      ])
      if (cancelled) return
      bridge = new AppBridge(
        null,
        { name: 'Centralu', version: APP_VERSION },
        {
          openLinks: {},
          serverTools: {},
          serverResources: {},
          logging: {},
          ...(onMessageRef.current ? { message: { text: {} } } : {}),
          sandbox: { csp: frame.sandbox.csp, permissions: frame.sandbox.permissions },
          experimental: { [CHANGED_NOTIFICATION]: {} },
        },
        { hostContext: hostContext(scaleRef.current, boxRef.current, fillRef.current ? iframe : null) },
      )
      const from = { projectId, instanceId }
      const live = bridge
      bridge.oncalltool = async (params) => {
        const stop = keepAlive(live, params._meta?.progressToken, beats.current)
        try {
          return (await platform.appViews.callTool(appId, params.name, params.arguments ?? {}, from)) as never
        } finally {
          stop()
        }
      }
      bridge.onreadresource = async (params) => (await platform.miniapps.readResource({ appId, uri: params.uri, ...from })) as never
      bridge.onopenlink = async ({ url }) => {
        if (typeof url !== 'string' || !OPENABLE.test(url)) return { isError: true }
        if (!(await askToOpen(url))) return { isError: true }
        try {
          await platform.system.openUrl(url)
        } catch {
          return { isError: true }
        }
        return {}
      }
      const settle = settlingHeight()
      bridge.onsizechange = ({ height: h }) => {
        if (fillRef.current) return
        if (typeof h === 'number' && Number.isFinite(h)) setHeight(settle(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(h))), iframe.clientWidth))
      }
      bridge.onmessage = async (params) => {
        const deliver = onMessageRef.current
        if (!deliver) return { isError: true }
        const delivered = await deliver({ role: params.role, content: params.content })
        return delivered === false ? { isError: true } : {}
      }
      bridge.onloggingmessage = () => {}
      const relay = new DragRelay(() => iframe, () => ({ appId, projectId }), platform.capabilities.frameDragEndInPage)
      bridge.fallbackNotificationHandler = async (n) => {
        if (n.method === APP_DRAG_NOTIFICATION) relay.take(n.params)
      }
      bridge.oninitialized = () => {
        if (cancelled || !bridge) return
        bridge.setHostContext(hostContext(scaleRef.current, boxRef.current, fillRef.current ? iframe : null))
        sent.current.change = changeRef.current
        setPhase('ready')
      }
      await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!))
      if (cancelled) {
        void bridge.close()
        return
      }
      bridgeRef.current = bridge
      if (frame.allow) iframe.setAttribute('allow', frame.allow)
      else iframe.removeAttribute('allow')
      iframe.src = withScheme(frame.url, activeTheme())
      loadedUrl.current = frame.url
    })().catch((e: unknown) => {
      if (cancelled) return
      const message = errorMessage(e)
      setError(message)
      setPhase('error')
      onFailedRef.current?.(message)
    })

    const heartbeats = beats.current
    return () => {
      cancelled = true
      loadedUrl.current = null
      bridgeRef.current = null
      if (bridge) void bridge.close()
      for (const t of heartbeats) clearInterval(t)
      heartbeats.clear()
      settleLink(false)
    }
  }, [platform, appId, projectId, instanceId, askToOpen, settleLink, reload])

  const refreshing = useRef<{ url: string; request: Promise<void> } | null>(null)
  const resyncsSeen = useRef(hostResyncs)
  useEffect(() => {
    if (hostResyncs === resyncsSeen.current) return
    resyncsSeen.current = hostResyncs
    const loaded = loadedUrl.current
    if (loaded === null || refreshing.current?.url === loaded) return
    const request = viewReconnect(platform, () => platform.miniapps.viewFrame({ appId, instanceId, projectId, hostOrigin: window.location.origin }), () => {
      if (loadedUrl.current === loaded) setPhase('reconnecting')
    }).then(
      (frame) => {
        if (loadedUrl.current !== loaded) return
        if (frame.url === loaded) {
          setPhase('ready')
          return
        }
        nextFrame.current = frame
        setReload((n) => n + 1)
      },
      (e: unknown) => {
        if (loadedUrl.current !== loaded) return
        const message = errorMessage(e)
        setError(message)
        setPhase('error')
        onFailedRef.current?.(message)
      },
    ).finally(() => {
      if (refreshing.current?.request === request) {
        resyncsSeen.current = useStore.getState().hostResyncs
        refreshing.current = null
      }
    })
    refreshing.current = { url: loaded, request }
  }, [hostResyncs, platform, appId, projectId, instanceId])

  useLayoutEffect(
    () => () => {
      const b = bridgeRef.current
      if (b) void b.teardownResource({}, { timeout: TEARDOWN_WAIT_MS }).catch(() => {})
    },
    [],
  )

  useEffect(() => {
    const b = bridgeRef.current
    if (phase !== 'ready' || !b) return
    if (toolInput !== undefined && !sent.current.input) {
      sent.current.input = true
      void b.sendToolInput({ arguments: toolInput })
    }
    if ((toolResult !== undefined || toolCancelled !== undefined) && !sent.current.result) {
      if (!sent.current.input) {
        sent.current.input = true
        void b.sendToolInput({ arguments: {} })
      }
      sent.current.result = true
      if (toolResult !== undefined) void b.sendToolResult(toolResult as never)
      else void b.sendToolCancelled({ reason: toolCancelled })
    }
  }, [phase, toolInput, toolResult, toolCancelled])

  useEffect(() => {
    const b = bridgeRef.current
    if (phase !== 'ready' || !b) return
    b.setHostContext(hostContext(scale, boxRef.current, fill ? iframeRef.current : null))
  }, [phase, scale, fill, themeRevision])

  useEffect(() => {
    const iframe = iframeRef.current
    if (!fill || phase !== 'ready' || !iframe || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => bridgeRef.current?.setHostContext(hostContext(scaleRef.current, boxRef.current, iframe)))
    ro.observe(iframe)
    return () => ro.disconnect()
  }, [fill, phase])

  useEffect(() => {
    const b = bridgeRef.current
    if (phase !== 'ready' || !b || signal === undefined || held) return
    const last = sent.current.change
    if (last === signal) return
    sent.current.change = signal
    if (by === instanceId && signal === (last ?? 0) + 1) return
    void b.notification({ method: CHANGED_NOTIFICATION, params: {} })
  }, [phase, signal, by, instanceId, held])

  useImperativeHandle(
    ref,
    () => ({
      async teardown() {
        const b = bridgeRef.current
        if (!b || phase !== 'ready') return 'not-connected'
        let outcome: MiniappFrameTeardown
        try {
          await b.teardownResource({}, { timeout: TEARDOWN_WAIT_MS })
          outcome = 'answered'
        } catch (e) {
          outcome = /timed? ?out/i.test(errorMessage(e)) ? 'timeout' : 'failed'
        }
        bridgeRef.current = null
        void b.close()
        for (const t of beats.current) clearInterval(t)
        beats.current.clear()
        iframeRef.current?.removeAttribute('src')
        loadedUrl.current = null
        setPhase('closed')
        return outcome
      },
    }),
    [phase],
  )

  return (
    <div ref={boxRef} className={`${className ?? ''} ${loading ? 'relative' : ''}`} data-testid="app-frame" data-phase={phase}>
      {(phase === 'loading' || phase === 'reconnecting') &&
        (phase === 'reconnecting' ? (
          <div className="px-3 py-2 text-sm text-ink-muted" data-testid="app-frame-loading">
            Reconnecting…
          </div>
        ) : loading ? (
          <div className="absolute inset-0 z-10 flex" data-testid="app-frame-loading">
            {loading}
          </div>
        ) : (
          <div className="px-3 py-2 text-sm text-ink-muted" data-testid="app-frame-loading">
            Loading mini app view…
          </div>
        ))}
      {phase === 'error' && !onFailed && (
        <div className="rounded-md border border-line bg-surface-raised px-3 py-2 text-sm text-ink-muted" role="alert" data-testid="app-frame-error">
          This mini app view could not be shown: {error}
        </div>
      )}
      <iframe
        ref={iframeRef}
        title={`${appId} view`}
        sandbox={PROXY_SANDBOX}
        data-testid="app-frame-iframe"
        className={`block rounded-md border border-line ${fill ? 'min-h-0 w-full flex-1' : 'box-content w-[calc(100%-2px)]'}`}
        style={{
          ...(fill ? {} : { height: height / pageZoom(scale) }),
          display: phase === 'ready' || phase === 'loading' || phase === 'reconnecting' ? 'block' : 'none',
          colorScheme: theme,
        }}
      />
      {linkAsk && (
        <InlineConfirm
          text={
            <>
              This mini app wants to open <BoundedText text={linkAsk.url} className="max-h-24 font-mono text-ink-muted" />
            </>
          }
          yesLabel="Open"
          onYes={() => settleLink(true)}
          onNo={() => settleLink(false)}
          testId="app-frame-link-ask"
          yesTestId="app-frame-link-open"
          noTestId="app-frame-link-cancel"
        />
      )}
    </div>
  )
})
