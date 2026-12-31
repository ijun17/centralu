import {
  HANDSHAKE_TIMEOUT_MS,
  PROTOCOL_VERSION,
  callBudgetMs,
  SHOWS_MINIAPP_NAMES,
  SHOWS_HOST_REQUESTS,
  miniappMethodName,
  errorMessage,
  isRecord,
  parseRpcResult,
  parseServerFrame,
  secretCall,
  secretFlags,
  unsentBudgetMs,
  type NormalizedEvent,
  type RpcMethodName,
  type RpcParams,
  type RpcResult,
  type SecretFlag,
} from '@cc/protocol/client'
import { EventCursor } from '@cc/common'
import type { ConnectionState, Unsubscribe } from '../ports/index.js'
import { deliver } from '../deliver.js'
import { HeldEvents, type NextFrame } from './held-events.js'

export type RpcClientOptions = {
  url: string
  token: string
  WebSocketImpl?: typeof WebSocket
  maxBackoffMs?: number
  callTimeoutMs?: number
  handshakeTimeoutMs?: number
  maxPendingCalls?: number
  maxQueuedBytes?: number
  nextFrame?: NextFrame
}

type Pending = {
  method: RpcMethodName
  viewRead: boolean
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  queued: string | null
  bytes: number
}

const DEFAULT_MAX_PENDING_CALLS = 512
const DEFAULT_MAX_QUEUED_BYTES = 64 * 1024 * 1024

const rpcError = (message: string, code: string, retryable: boolean, data?: unknown) => Object.assign(new Error(message), { code, retryable, ...(data !== undefined ? { data } : {}) })

const endpointUrl = (url: string): string => new URL(url).toString()

export class RpcClient {
  private ws: WebSocket | null = null
  private pending = new Map<string, Pending>()
  private queuedBytes = 0
  private eventHandlers = new Set<(e: NormalizedEvent, id?: string) => void>()
  private termHandlers = new Set<(e: { terminalId: string; data: string }) => void>()
  private termExitHandlers = new Set<(e: { terminalId: string; exitCode: number | null }) => void>()
  private connHandlers = new Set<(s: ConnectionState) => void>()
  private readonly held: HeldEvents
  private nextId = 1
  private readonly cursor = new EventCursor()
  private greeted = false
  private ready = false
  private miniappNames = false
  private takes: readonly SecretFlag[] = []
  private attempt = 0
  private closed = false
  private hostDown = false
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private handshakeTimer: ReturnType<typeof setTimeout> | undefined
  private readonly WS: typeof WebSocket

  updateEndpoint(next: string, token: string): void {
    const url = endpointUrl(next)
    const wasDown = this.hostDown
    this.hostDown = false
    if (this.opts.url === url && this.opts.token === token) {
      if (wasDown) this.connect()
      return
    }
    this.opts = { ...this.opts, url, token }
    this.attempt = 0
    this.cursor.forget()
    this.ready = false
    this.clearTimers()
    this.detach(this.ws)
    this.ws = null
    this.held.deliver()
    this.failInFlight('Host restarted')
    this.connect()
  }

  waitForEndpoint(): void {
    this.hostDown = true
    if (this.ready) return
    this.clearTimers()
    if (!this.ws) return
    this.detach(this.ws)
    this.ws = null
    this.emitConn('disconnected')
  }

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
    this.held = new HeldEvents((event, id) => deliver(this.eventHandlers, event, id), opts.nextFrame)
  }

  get connectionState(): ConnectionState {
    if (this.closed) return 'disconnected'
    return this.ready ? 'connected' : 'connecting'
  }

  connect(): void {
    if (this.closed) return
    if (this.ws) return
    this.clearTimers()
    this.ready = false
    this.emitConn('connecting')
    const ws = new this.WS(this.opts.url)
    this.ws = ws
    this.handshakeTimer = setTimeout(() => this.lost(ws), this.opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS)

    ws.onopen = () => {
      if (this.ws !== ws) return
      ws.send(
        JSON.stringify({
          kind: 'hello',
          token: this.opts.token,
          protocolVersion: PROTOCOL_VERSION,
          shows: [SHOWS_HOST_REQUESTS, SHOWS_MINIAPP_NAMES],
          ...this.cursor.resumeFrom(),
        }),
      )
    }

    ws.onmessage = (e: MessageEvent) => {
      if (this.ws !== ws) return
      this.onFrame(String(e.data))
    }

    ws.onclose = () => this.lost(ws)

    ws.onerror = () => {}
  }

  private lost(ws: WebSocket): void {
    if (this.ws !== ws) return
    this.detach(ws)
    this.ws = null
    this.ready = false
    this.clearTimers()
    this.held.deliver()
    if (this.closed) return
    this.failInFlight('Connection lost')
    if (!this.hostDown) {
      const delay = Math.min(this.opts.maxBackoffMs ?? 5000, 200 * 2 ** this.attempt++)
      this.reconnectTimer = setTimeout(() => this.connect(), delay)
    }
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
    if (frame?.kind !== 'event' && frame?.kind !== 'term' && frame?.kind !== 'term_exit') this.held.deliver()
    if (!frame) return this.salvage(json)

    if ('kind' in frame && frame.kind === 'hello_ok') {
      if (this.ready) return
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = undefined
      const greeted = this.greeted
      this.greeted = true
      this.ready = true
      this.miniappNames = frame.miniappNames === true
      this.takes = secretFlags(frame)
      this.attempt = 0
      const c = this.cursor.greet(frame)
      const resync = c.firstContact ? greeted : c.resync
      this.flush()
      this.emitConn('connected')
      if (resync) this.emitConn('resync_required')
      return
    }
    if (!this.ready) return
    if (frame.kind === 'event') {
      if (!this.cursor.take(frame.seq)) return
      this.held.hold(frame.event, this.cursor.eventId(frame.seq))
      return
    }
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
      if (!frame.ok) return p.reject(rpcError(frame.error.message, frame.error.code, frame.error.retryable, frame.error.data))
      let result: unknown
      try {
        result = parseRpcResult(p.method, frame.result)
      } catch (e) {
        return p.reject(rpcError(`Could not read the host's answer to ${p.method}: ${errorMessage(e)}`, 'internal', false))
      }
      p.resolve(result)
    }
  }

  private salvage(json: unknown): void {
    if (!this.ready) return
    if (!isRecord(json) || json.kind !== 'res' || typeof json.id !== 'string') return
    const p = this.take(json.id)
    if (!p) return
    const error = json.error
    const message = isRecord(error) && typeof error.message === 'string' ? error.message : 'Malformed response from the host'
    p.reject(rpcError(message, 'internal', false))
  }

  private take(id: string): Pending | undefined {
    const p = this.pending.get(id)
    if (!p) return undefined
    this.pending.delete(id)
    clearTimeout(p.timer)
    if (p.queued !== null) this.queuedBytes -= p.bytes
    return p
  }

  private flush(): void {
    const ws = this.ws
    if (!this.ready || !ws) return
    for (const [id, p] of this.pending) {
      if (p.queued === null) continue
      const params = p.queued
      p.queued = null
      this.queuedBytes -= p.bytes
      clearTimeout(p.timer)
      p.timer = this.expire(id, callBudgetMs(p.method))
      ws.send(this.callFrame(id, p.method, params))
    }
  }

  private expire(id: string, budgetMs: number): Pending['timer'] {
    return setTimeout(() => {
      const p = this.take(id)
      p?.reject(Object.assign(rpcError(`RPC timed out: ${p.method}`, 'timeout', true), { sent: p.queued === null }))
    }, this.opts.callTimeoutMs ?? budgetMs)
  }

  private callFrame(id: string, method: RpcMethodName, params: string): string {
    return `{"kind":"rpc","id":"${id}","method":"${this.miniappNames ? miniappMethodName(method) : method}","params":${params}}`
  }

  private failInFlight(reason: string): void {
    for (const [id, p] of [...this.pending]) {
      if (p.queued !== null) continue
      this.take(id)
      p.reject(rpcError(p.viewRead ? `${reason} while opening this mini app screen` : `${reason} before an answer came — the host may or may not have done this; check before trying again`, 'connection_lost', false))
    }
  }

  call<M extends RpcMethodName>(method: M, params: RpcParams<M>): Promise<RpcResult<M>>
  call(method: RpcMethodName, params: object): Promise<unknown> {
    if (this.closed) return Promise.reject(rpcError('Connection closed', 'connection_closed', false))
    const secret = secretCall(method)
    if (secret && !this.ready) return Promise.reject(rpcError(`Centralu is not connected right now, and ${secret.what} does not wait for it. Once it is back, ${secret.again}. Nothing was sent.`, 'refused', false))
    if (secret && !this.takes.includes(secret.flag)) return Promise.reject(rpcError(`This Centralu host is older than the window and cannot take ${secret.what}. Update it, then ${secret.again}. Nothing was sent.`, 'refused', false))
    const id = String(this.nextId++)
    const body = JSON.stringify(params)
    const maxPending = this.opts.maxPendingCalls ?? DEFAULT_MAX_PENDING_CALLS
    if (this.pending.size >= maxPending) {
      return Promise.reject(rpcError(`Too many requests are waiting for the host (${maxPending}); this one was not sent`, 'overloaded', true))
    }
    const bytes = this.ready ? 0 : new TextEncoder().encode(body).byteLength
    const maxQueued = this.opts.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES
    if (this.queuedBytes + bytes > maxQueued) {
      return Promise.reject(rpcError('Too much is waiting for the host to reconnect; this request was not sent', 'overloaded', true))
    }
    return new Promise<unknown>((resolve, reject) => {
      const ws = this.ready ? this.ws : null
      const timer = this.expire(id, ws ? callBudgetMs(method) : unsentBudgetMs(method))
      const viewRead = ['miniapps.viewFrame', 'miniapps.recoverView', 'miniapps.inlineReopen', 'miniapps.inlineViews', 'miniapps.holdViews'].includes(method) ||
        (method === 'miniapps.openView' && 'openKey' in params && typeof params.openKey === 'string')
      this.pending.set(id, { method, viewRead, resolve, reject, timer, queued: ws ? null : body, bytes })
      this.queuedBytes += bytes
      ws?.send(this.callFrame(id, method, body))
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

  listenerCounts(): Record<string, number> {
    return { events: this.eventHandlers.size, terminal: this.termHandlers.size, terminalExit: this.termExitHandlers.size, connection: this.connHandlers.size }
  }

  private emitConn(s: ConnectionState): void {
    this.held.deliver()
    deliver(this.connHandlers, s)
  }

  close(): void {
    this.held.deliver()
    this.closed = true
    this.ready = false
    this.clearTimers()
    this.detach(this.ws)
    this.ws = null
    for (const [id] of [...this.pending]) {
      this.take(id)?.reject(rpcError('Connection closed', 'connection_closed', false))
    }
  }
}
