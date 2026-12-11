import {
  HANDSHAKE_TIMEOUT_MS,
  PROTOCOL_VERSION,
  callBudgetMs,
  SHOWS_HOST_REQUESTS,
  errorMessage,
  isRecord,
  parseRpcResult,
  parseServerFrame,
  type NormalizedEvent,
  type RpcMethodName,
  type RpcParams,
  type RpcResult,
} from '@cc/protocol/client'
import { EventCursor } from '@cc/common'
import type { ConnectionState, Unsubscribe } from '../ports/index.js'
import { deliver } from '../deliver.js'

/** The WS RPC client (protocol.md §1): the one place that lets ui not know WebSocket */
export type RpcClientOptions = {
  url: string
  token: string
  WebSocketImpl?: typeof WebSocket
  maxBackoffMs?: number
  /** Overrides the method's budget, the last resort for a host that never answers */
  callTimeoutMs?: number
  /** How long an open socket may go without `hello_ok` before it is dropped and retried */
  handshakeTimeoutMs?: number
  /** The most calls that may wait for the host at once, sent or not */
  maxPendingCalls?: number
  /** The most bytes of unsent frames that may wait for a connection */
  maxQueuedBytes?: number
  /** A dev browser tab's key from the person's trust (`host.trustDevTab`), read at each hello: the host restores the trust on the new socket */
  devTabKey?: () => string | null
  /** Runs `deliver` when held events go out, answering its cancel; the next animation frame by default (`nextFrame`) */
  nextFrame?: (deliver: () => void) => () => void
}

/** `frame`: null once sent over an authenticated socket; only such a call is rejected on a disconnect */
type Pending = {
  method: RpcMethodName
  viewRead: boolean
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  frame: string | null
  bytes: number
}

/**
 * protocol.md §1. Unbounded, 100,000 calls made while disconnected are all queued, each with its frame and a timer
 * (measured). 512 is far above the largest burst, a resync (a history page per held conversation and a few lists);
 * 64 MiB fits the largest call, a pasted 20 MiB attachment (about 27 MiB as base64).
 */
const DEFAULT_MAX_PENDING_CALLS = 512
const DEFAULT_MAX_QUEUED_BYTES = 64 * 1024 * 1024

/** The longest received events wait for a frame that does not come (no DOM, a stalled page) */
const HELD_EVENTS_MAX_MS = 100

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

/**
 * The next animation frame. A hidden window draws nothing, so there is no frame to wait for, and its timers run up to a
 * second late: an approval's notification would wait that long. It hands events on at once, and a window that turns
 * hidden while they wait hands them on then.
 */
function nextFrame(run: () => void): () => void {
  if (hidden()) {
    run()
    return () => {}
  }
  const timer = setTimeout(run, HELD_EVENTS_MAX_MS)
  const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : null
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', run)
  return () => {
    clearTimeout(timer)
    if (frame !== null) cancelAnimationFrame(frame)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', run)
  }
}

/** Every error a call rejects with, the host's and the client's own */
const rpcError = (message: string, code: string, retryable: boolean) => Object.assign(new Error(message), { code, retryable })

/** An endpoint in the one spelling `URL` gives it, so two spellings of one address compare equal */
const endpointUrl = (url: string): string => new URL(url).toString()

export class RpcClient {
  private ws: WebSocket | null = null
  /** In the order made, which is the order unsent frames go out in */
  private pending = new Map<string, Pending>()
  /** Of the frames in `pending` not sent yet */
  private queuedBytes = 0
  private eventHandlers = new Set<(e: NormalizedEvent, id?: string) => void>()
  private termHandlers = new Set<(e: { terminalId: string; data: string }) => void>()
  private termExitHandlers = new Set<(e: { terminalId: string; exitCode: number | null }) => void>()
  private connHandlers = new Set<(s: ConnectionState) => void>()
  /**
   * Received events, waiting for the next frame to go out together (protocol.md §1, #2792). Each socket message is a
   * task of its own and React draws once per task: with 9 sessions streaming, a frame's worth at once takes a third off
   * the main thread's work (e2e/perf-socket.spec.ts). Any other frame and any connection change delivers them first,
   * so nothing overtakes an event the host sent before it: an answer read before its events would take a history page,
   * then append its deltas again.
   */
  private held: { event: NormalizedEvent; id: string | undefined }[] = []
  private cancelFrame: (() => void) | null = null
  private nextId = 1
  /**
   * Drops repeats and a first-met host's replay, and carries the host lifetime (protocol.md §1). A repeat dispatched
   * twice (measured) doubles streamed text for good.
   */
  private readonly cursor = new EventCursor()
  /** A first meeting after a completed handshake is a new host: the screen re-reads what it holds */
  private greeted = false
  /** `hello_ok` arrived: only then are calls sent and `connected` reported (protocol.md §1) */
  private ready = false
  /** Connection rights reported by `hello_ok` (`'limited'` on limited credentials, `'full'` otherwise; null while disconnected) */
  private connectionRights: 'full' | 'limited' | null = null
  private devTrusted = false
  private attempt = 0
  private closed = false
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private handshakeTimer: ReturnType<typeof setTimeout> | undefined
  private readonly WS: typeof WebSocket

  /** A revived host has a new port and token (docs/runtime-lessons/front-door-and-store.md SW1) */
  updateEndpoint(next: string, token: string): void {
    // The same address is no change: in keeper mode the shell repeats `ready` whenever the keeper's view changes, and
    // each would drop the socket, reject the calls in flight and force a resync
    const url = endpointUrl(next)
    if (this.opts.url === url && this.opts.token === token) return
    this.opts = { ...this.opts, url, token }
    this.attempt = 0
    // A new host numbers events from the start: the next hello is a first contact
    this.cursor.forget()
    this.ready = false
    this.connectionRights = null
    this.devTrusted = false
    this.clearTimers()
    // Detached first: close() is asynchronous, and the old onclose would clear the new socket and open another
    // reconnect, two sockets applying each streaming delta twice (measured)
    this.detach(this.ws)
    this.ws = null
    // The old host's last events, once a call made on hearing them waits for the new one
    this.deliverHeld()
    // Their answers never come, and the onclose that would reject them was just detached
    this.failInFlight('Host restarted')
    this.connect()
  }

  /** Takes a socket out of service: no handler of it runs again (see updateEndpoint), and it is closed */
  private detach(ws: WebSocket | null): void {
    if (!ws) return
    ws.onopen = null
    ws.onmessage = null
    ws.onclose = null
    ws.onerror = null
    ws.close()
  }

  private clearTimers(): void {
    clearTimeout(this.reconnectTimer)
    clearTimeout(this.handshakeTimer)
    this.reconnectTimer = undefined
    this.handshakeTimer = undefined
  }

  constructor(private opts: RpcClientOptions) {
    this.opts = { ...opts, url: endpointUrl(opts.url) }
    this.WS = opts.WebSocketImpl ?? WebSocket
  }

  get connectionState(): ConnectionState {
    if (this.closed) return 'disconnected'
    return this.ready ? 'connected' : 'connecting'
  }

  get rights(): 'full' | 'limited' | null {
    return this.connectionRights
  }

  /** Whether this socket's hello restored the person's trust in this dev browser tab (`devTabKey`) */
  get trustedDev(): boolean {
    return this.devTrusted
  }

  connect(): void {
    if (this.closed) return
    // The backoff timer and updateEndpoint can overlap: never two sockets
    if (this.ws) return
    this.clearTimers()
    this.ready = false
    this.connectionRights = null
    this.devTrusted = false
    this.emitConn('connecting')
    const ws = new this.WS(this.opts.url)
    this.ws = ws
    // A host that accepts but never answers hello (wedged, or not ours) would hold 'connecting' for good
    this.handshakeTimer = setTimeout(() => this.lost(ws), this.opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS)

    ws.onopen = () => {
      if (this.ws !== ws) return
      ws.send(
        JSON.stringify({
          kind: 'hello',
          token: this.opts.token,
          protocolVersion: PROTOCOL_VERSION,
          // This window shows the cards of the limited credential's calls (#1405); a host counts on it only with the token
          shows: [SHOWS_HOST_REQUESTS],
          ...this.cursor.resumeFrom(),
          ...devTabKeyField(this.opts.devTabKey?.()),
        }),
      )
    }

    ws.onmessage = (e: MessageEvent) => {
      if (this.ws !== ws) return
      this.onFrame(String(e.data))
    }

    ws.onclose = () => this.lost(ws)

    ws.onerror = () => {
      /* Does nothing here, since onclose follows */
    }
  }

  /** The socket is gone (closed, or it never finished the handshake): reject what is unknowable and retry */
  private lost(ws: WebSocket): void {
    if (this.ws !== ws) return
    this.detach(ws)
    this.ws = null
    this.ready = false
    this.connectionRights = null
    this.devTrusted = false
    this.clearTimers()
    // Once the socket is out of service: a call made on hearing them waits for the reconnect, rather than going into the
    // dead socket and failing as one that may have reached the host
    this.deliverHeld()
    if (this.closed) return
    // Its answer never comes, even after a reconnect; left alone, a session would sit at 'working' for good
    this.failInFlight('Connection lost')
    // The retry is armed before anyone hears about the drop: what a listener does can never cost the reconnect
    const delay = Math.min(this.opts.maxBackoffMs ?? 5000, 200 * 2 ** this.attempt++)
    this.reconnectTimer = setTimeout(() => this.connect(), delay)
    this.emitConn('disconnected')
  }

  private onFrame(raw: string): void {
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      return
    }
    const parsed = parseServerFrame(json)
    const frame = parsed.success ? parsed.data : null
    // Terminal output goes to its own readers, in its own order: it need not wait, nor flush what waits
    if (frame?.kind !== 'event' && frame?.kind !== 'term' && frame?.kind !== 'term_exit') this.deliverHeld()
    if (!frame) return this.salvage(json) // Ignores an unknown frame (forward compatibility)

    if ('kind' in frame && frame.kind === 'hello_ok') {
      if (this.ready) return // A repeat changes nothing
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = undefined
      const greeted = this.greeted
      this.greeted = true
      this.ready = true
      this.connectionRights = frame.rights ?? 'full'
      this.devTrusted = frame.trustedDev === true
      this.attempt = 0
      // protocol.md §1: a gap that cannot be replayed is read from the snapshot, and so is what the screen held when a
      // new host is met
      const c = this.cursor.greet(frame)
      const resync = c.firstContact ? greeted : c.resync
      // Calls made while connecting go out first, in order, then the rest of the app hears about it
      this.flush()
      this.emitConn('connected')
      if (resync) this.emitConn('resync_required')
      return
    }
    if (!this.ready) return
    if (frame.kind === 'event') {
      if (!this.cursor.take(frame.seq)) return // A repeat (#82), or a first-met host's old news (#173)
      if (this.held.push({ event: frame.event, id: this.cursor.eventId(frame.seq) }) === 1)
        this.cancelFrame = (this.opts.nextFrame ?? nextFrame)(() => this.deliverHeld())
      return
    }
    // Terminal output carries no seq (it does not ride the resend buffer — see envelope)
    if (frame.kind === 'term') {
      deliver(this.termHandlers, { terminalId: frame.terminalId, data: frame.data })
      return
    }
    if (frame.kind === 'term_exit') {
      deliver(this.termExitHandlers, { terminalId: frame.terminalId, exitCode: frame.exitCode })
      return
    }
    if (frame.kind === 'res') {
      const p = this.take(frame.id)
      if (!p) return
      // Read through the method's result schema, once (protocol.md §4): its defaults apply only to what is parsed
      if (!frame.ok) return p.reject(rpcError(frame.error.message, frame.error.code, frame.error.retryable))
      // Already out of `pending`: a read that threw would leave its caller waiting for good
      let result: unknown
      try {
        result = parseRpcResult(p.method, frame.result)
      } catch (e) {
        return p.reject(rpcError(`Could not read the host's answer to ${p.method}: ${errorMessage(e)}`, 'internal', false))
      }
      p.resolve(result)
    }
  }

  /**
   * Ends an awaited call whose failure frame is unreadable (a code this build lacks, `ENOENT` measured; a host of
   * another version; a proxy) rather than leave its screen loading to the 30 s timeout (protocol.md §5). An unreadable
   * success is not passed on as a result: a value that failed validation would break elsewhere on screen.
   */
  private salvage(json: unknown): void {
    if (!this.ready) return
    if (!isRecord(json) || json.kind !== 'res' || typeof json.id !== 'string') return
    const p = this.take(json.id)
    if (!p) return
    const error = json.error
    const message = isRecord(error) && typeof error.message === 'string' ? error.message : 'Malformed response from the host'
    p.reject(rpcError(message, 'internal', false))
  }

  /** Clears its timer and its queued bytes too */
  private take(id: string): Pending | undefined {
    const p = this.pending.get(id)
    if (!p) return undefined
    this.pending.delete(id)
    clearTimeout(p.timer)
    if (p.frame !== null) this.queuedBytes -= p.bytes
    return p
  }

  /** Every unsent call, oldest first */
  private flush(): void {
    const ws = this.ws
    if (!this.ready || !ws) return
    for (const p of this.pending.values()) {
      if (p.frame === null) continue
      const frame = p.frame
      p.frame = null
      this.queuedBytes -= p.bytes
      ws.send(frame)
    }
  }

  /** Every sent, unanswered call: its outcome is unknown, so it is never resent or retryable (protocol.md §1) */
  private failInFlight(reason: string): void {
    for (const [id, p] of [...this.pending]) {
      if (p.frame !== null) continue
      this.take(id)
      p.reject(rpcError(p.viewRead ? `${reason} while opening this app screen` : `${reason} before an answer came — the host may or may not have done this; check before trying again`, 'connection_lost', false))
    }
  }

  /**
   * The name, params and result all come from `RpcMethods`: a `call<T>(method: string)` would check none of them, and
   * a change in `commands.ts` makes the compiler point at every caller.
   */
  call<M extends RpcMethodName>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>
  // What resolves a call went through `parseRpcResult` for its method (see `onFrame`), which is what the signature above says
  call(method: RpcMethodName, params: object): Promise<unknown> {
    if (this.closed) return Promise.reject(rpcError('Connection closed', 'connection_closed', false))
    const id = String(this.nextId++)
    const frame = JSON.stringify({ kind: 'rpc', id, method, params })
    // Refused before it is queued, so nothing happened and it may be tried again
    const maxPending = this.opts.maxPendingCalls ?? DEFAULT_MAX_PENDING_CALLS
    if (this.pending.size >= maxPending) {
      return Promise.reject(rpcError(`Too many requests are waiting for the host (${maxPending}); this one was not sent`, 'overloaded', true))
    }
    const bytes = this.ready ? 0 : new TextEncoder().encode(frame).byteLength
    const maxQueued = this.opts.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES
    if (this.queuedBytes + bytes > maxQueued) {
      return Promise.reject(rpcError('Too much is waiting for the host to reconnect; this request was not sent', 'overloaded', true))
    }
    return new Promise<unknown>((resolve, reject) => {
      // For a host that swallows an answer on a live socket (a handler bug, a hang), and a call never sent
      const timer = setTimeout(() => {
        if (!this.take(id)) return
        reject(rpcError(`RPC timed out: ${method}`, 'timeout', true))
      }, this.opts.callTimeoutMs ?? callBudgetMs(method))
      const ws = this.ready ? this.ws : null
      const viewRead = ['apps.viewFrame', 'apps.recoverView', 'apps.inlineReopen', 'apps.inlineViews', 'apps.holdViews'].includes(method) ||
        (method === 'apps.openView' && 'openKey' in params && typeof params.openKey === 'string')
      this.pending.set(id, { method, viewRead, resolve, reject, timer, frame: ws ? null : frame, bytes })
      this.queuedBytes += bytes
      ws?.send(frame)
    })
  }

  onEvent(handler: (e: NormalizedEvent, id?: string) => void): Unsubscribe {
    this.eventHandlers.add(handler)
    return () => this.eventHandlers.delete(handler)
  }

  onTerminalOutput(handler: (e: { terminalId: string; data: string }) => void): Unsubscribe {
    this.termHandlers.add(handler)
    return () => this.termHandlers.delete(handler)
  }

  onTerminalExit(handler: (e: { terminalId: string; exitCode: number | null }) => void): Unsubscribe {
    this.termExitHandlers.add(handler)
    return () => this.termExitHandlers.delete(handler)
  }

  onConnectionChange(handler: (s: ConnectionState) => void): Unsubscribe {
    this.connHandlers.add(handler)
    return () => this.connHandlers.delete(handler)
  }

  private emitConn(s: ConnectionState): void {
    this.deliverHeld()
    deliver(this.connHandlers, s)
  }

  private deliverHeld(): void {
    this.cancelFrame?.()
    this.cancelFrame = null
    const batch = this.held
    if (!batch.length) return
    this.held = []
    for (const { event, id } of batch) deliver(this.eventHandlers, event, id)
  }

  /** For good (protocol.md §1): a timer left behind would hold the process open until it fires */
  close(): void {
    this.deliverHeld()
    this.closed = true
    this.ready = false
    this.connectionRights = null
    this.devTrusted = false
    this.clearTimers()
    this.detach(this.ws)
    this.ws = null
    for (const [id] of [...this.pending]) {
      this.take(id)?.reject(rpcError('Connection closed', 'connection_closed', false))
    }
  }
}

function devTabKeyField(key: string | null | undefined): { devTabKey?: string } {
  return key ? { devTabKey: key } : {}
}
