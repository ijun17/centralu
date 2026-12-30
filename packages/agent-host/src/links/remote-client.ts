import WebSocket from 'ws'
import { CANCEL_CALL_METHOD, HANDSHAKE_TIMEOUT_MS, callBudgetMs, errorMessage, HostBuild, PROTOCOL_VERSION, ProtocolError, ProtocolErrorCode, SHOWS_MINIAPP_NAMES, secretFlags, type SecretFlag, miniappMethodName, parseServerFrame, type HostHandover, type HostLogon } from '@cc/protocol'
import { CREDENTIAL_FILE_UNREADABLE, proofNonce, provesCredential, provesToken } from '../transport/host-proof.js'
import { verifierOf } from '../lifecycle/serve-credentials.js'
import { rpcError } from '../kernel/rpc-error.js'
import { asObj, str, tryParseJson } from '../kernel/json-value.js'
import { EventCursor, PendingRequests } from '@cc/common'

export type RemoteHello = {
  resync: boolean
  newLifetime: boolean
  protocolVersion: number
  build?: HostBuild
  elevated?: boolean
  logon?: HostLogon
  handover?: HostHandover
  updateContinued?: { sessionId: string; at: number }[]
  takes?: readonly SecretFlag[]
}

export type LinkLoss = 'lost' | 'unproven'

export type RemoteRefusal = { code: 4001 | 4002; reason: string; error?: ProtocolError }

export type RemoteClientOptions = {
  url: string
  token: string
  WebSocketImpl?: typeof WebSocket
  handshakeTimeoutMs?: number
  callTimeoutMs?: number
  maxBackoffMs?: number
  redials?: number
  stableMs?: number
  protocolVersion?: number
  credential?: string
}

export type RemoteClientEvents = {
  hello?: (h: RemoteHello) => void
  event?: (event: unknown) => void
  terminal?: (frame: { terminalId: string; data?: string; exitCode?: number | null }) => void
  down?: (reason: string, detail: string) => void
  gaveUp?: (reason: string, cause: LinkLoss) => void
  refused?: (r: RemoteRefusal) => void
  call?: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>
}

export const MAX_INCOMING_CALLS = 16

export const linkAuth = (e: { url: string; token: string; line: { credential?: string } }): Pick<RemoteClientOptions, 'url' | 'token' | 'credential'> => ({
  url: e.url,
  token: e.token,
  ...(e.line.credential ? { credential: e.line.credential } : {}),
})

const DEFAULT_CALL_TIMEOUT_MS = 200_000

const linkError = (message: string, retryable: boolean, fact: { reason: 'closed' | 'unreachable' | 'dropped' }) => rpcError(message, 'internal', { retryable, data: fact })

export class RemoteClient {
  private ws: WebSocket | null = null
  private readonly pending = new PendingRequests()
  private nextId = 1
  private readonly cursor = new EventCursor()
  private ready = false
  private miniappNames = false
  private closed = false
  private attempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private handshakeTimer: ReturnType<typeof setTimeout> | undefined
  private stableTimer: ReturnType<typeof setTimeout> | undefined
  private settling = false
  private shortLived = 0
  private refusal: ProtocolError | undefined
  private readonly WS: typeof WebSocket

  constructor(
    private opts: RemoteClientOptions,
    private readonly on: RemoteClientEvents = {},
  ) {
    this.WS = opts.WebSocketImpl ?? WebSocket
  }

  get connected(): boolean {
    return this.ready
  }

  connect(): void {
    if (this.closed || this.ws) return
    this.clearTimers()
    this.ready = false
    this.refusal = undefined
    this.proving = null
    const ws = new this.WS(this.opts.url)
    this.ws = ws
    this.handshakeTimer = setTimeout(() => this.lost(ws, 'no answer to hello'), this.opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS)
    ws.on('open', () => {
      if (this.ws !== ws) return
      this.proving = proofNonce()
      ws.send(JSON.stringify({ kind: 'prove', nonce: this.proving, ...(this.opts.credential ? { credential: this.opts.credential } : {}) }))
    })
    ws.on('message', (data) => {
      if (this.ws !== ws) return
      if (this.proving !== null) return this.onProof(ws, String(data))
      this.onFrame(String(data))
    })
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return
      const proving = this.proving !== null
      this.proving = null
      if (proving && (code !== 4001 || String(reason) !== CREDENTIAL_FILE_UNREADABLE)) return this.lost(ws, `the forward's port closed before the host proved it holds the token (${code})`)
      this.onClose(ws, code, reason)
    })
    ws.on('error', () => {})
  }

  private proving: string | null = null

  private incoming = new Map<string, AbortController>()

  private onProof(ws: WebSocket, raw: string): void {
    const nonce = this.proving!
    this.proving = null
    const f = asObj(tryParseJson(raw))
    const proven = this.opts.credential ? provesCredential(verifierOf(this.opts.token), nonce, f.mac) : provesToken(this.opts.token, nonce, f.mac)
    if (f?.kind === 'proof' && f.nonce === nonce && proven) return this.sendHello(ws)
    const reason = "the forward's port answered without proving it is the machine's host"
    this.lost(ws, reason, reason, 'unproven')
  }

  private sendHello(ws: WebSocket): void {
    ws.send(
      JSON.stringify({
        kind: 'hello',
        token: this.opts.token,
        protocolVersion: this.opts.protocolVersion ?? PROTOCOL_VERSION,
        shows: [SHOWS_MINIAPP_NAMES],
        ...this.cursor.resumeFrom(),
      }),
    )
  }

  private onClose(ws: WebSocket, code: number, reason: Buffer): void {
    if (code === 4001 || code === 4002) {
      this.detach(ws)
      this.ws = null
      this.ready = false
      this.clearTimers()
      this.failAll(`The host refused the link: ${this.refusal?.message ?? String(reason)}`)
      this.on.refused?.({ code, reason: String(reason), ...(this.refusal ? { error: this.refusal } : {}) })
      return
    }
    const text = String(reason)
    this.lost(ws, `closed (${code})`, code === 1006 ? 'closed (1006) with no close frame: this side noticed first, the connection was lost' : `the machine's host closed it first: ${code}${text ? ` ${text}` : ''}`)
  }

  updateEndpoint(auth: Pick<RemoteClientOptions, 'url' | 'token' | 'credential'>): void {
    const sameHost = this.opts.url === auth.url
    this.opts = { ...this.opts, url: auth.url, token: auth.token, credential: auth.credential }
    if (!sameHost) {
      this.cursor.forget()
    }
    this.attempt = 0
    this.shortLived = 0
    if (this.ws) {
      const old = this.ws
      this.ws = null
      this.detach(old)
      this.ready = false
      this.failAll('The link moved to another address')
    }
    this.clearTimers()
    this.connect()
  }

  get credential(): string | undefined {
    return this.opts.credential
  }

  call(method: string, params: unknown, timeoutMs?: number, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) return Promise.reject(linkError('The link is closed', false, { reason: 'closed' }))
    if (!this.ready || !this.ws) return Promise.reject(linkError('The machine is not reachable right now', true, { reason: 'unreachable' }))
    if (signal?.aborted) return Promise.reject(rpcError('The call was cancelled', 'internal'))
    const ws = this.ws
    const id = String(this.nextId++)
    const withdraw = () => {
      try {
        ws.send(JSON.stringify({ kind: 'rpc', id: String(this.nextId++), method: CANCEL_CALL_METHOD, params: { id } }))
      } catch {}
    }
    const within = this.opts.callTimeoutMs ?? timeoutMs ?? Math.max(callBudgetMs(method), DEFAULT_CALL_TIMEOUT_MS)
    const answer = this.pending.wait(id, within, () => {
      withdraw()
      return rpcError(`The machine did not answer ${method} in time`, 'internal', { retryable: true, data: { reason: 'no_answer', within } })
    })
    const onAbort = () => {
      if (this.pending.reject(id, rpcError('The call was cancelled', 'internal'))) withdraw()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      ws.send(JSON.stringify({ kind: 'rpc', id, method: this.miniappNames ? miniappMethodName(method) : method, params }))
    } catch (e) {
      this.pending.reject(id, e instanceof Error ? e : new Error(errorMessage(e)))
    }
    return signal ? answer.finally(() => signal.removeEventListener('abort', onAbort)) : answer
  }

  close(): void {
    this.closed = true
    this.clearTimers()
    const ws = this.ws
    this.ws = null
    this.ready = false
    this.detach(ws)
    this.failAll('The link is closed')
  }

  private onFrame(raw: string): void {
    const json = tryParseJson(raw)
    if (json === undefined) return
    const parsed = parseServerFrame(json)
    if (!parsed.success) {
      const f = asObj(json)
      if (f.kind === 'res' && f.ok === false && typeof f.id === 'string') {
        this.pending.reject(f.id, rpcError(str(asObj(f.error).message, 'Malformed answer from the machine'), 'internal', { retryable: false }))
      }
      return
    }
    const frame = parsed.data
    if (frame.kind === 'rpc') {
      if (this.ready) this.onCall(frame.id, frame.method, frame.params)
      return
    }
    if (frame.kind === 'hello_ok') {
      if (this.ready) return
      clearTimeout(this.handshakeTimer)
      this.handshakeTimer = undefined
      const { resync, newLifetime } = this.cursor.greet(frame)
      this.ready = true
      this.miniappNames = frame.miniappNames === true
      this.attempt = 0
      if (this.opts.stableMs !== undefined) {
        this.settling = true
        this.stableTimer = setTimeout(() => {
          this.settling = false
          this.shortLived = 0
        }, this.opts.stableMs)
        this.stableTimer.unref?.()
      }
      this.on.hello?.({ resync, newLifetime, protocolVersion: frame.protocolVersion, ...(frame.build ? { build: frame.build } : {}), ...(typeof frame.elevated === 'boolean' ? { elevated: frame.elevated } : {}), ...(frame.logon ? { logon: frame.logon } : {}), ...(frame.handover ? { handover: frame.handover } : {}), ...(frame.updateContinued ? { updateContinued: frame.updateContinued } : {}), takes: secretFlags(frame) })
      return
    }
    if (frame.kind === 'res') {
      if (!this.ready && !frame.ok && frame.error.code === 'version_mismatch') {
        this.refusal = frame.error
        return
      }
      if (frame.ok) this.pending.resolve(frame.id, frame.result)
      else this.pending.reject(frame.id, Object.assign(new Error(frame.error.message), { code: frame.error.code, retryable: frame.error.retryable, ...(frame.error.data !== undefined ? { data: frame.error.data } : {}) }))
      return
    }
    if (!this.ready) return
    if (frame.kind === 'event') {
      if (!this.cursor.take(frame.seq)) return
      this.on.event?.(frame.event)
      return
    }
    if (frame.kind === 'term') {
      this.on.terminal?.({ terminalId: frame.terminalId, data: frame.data })
      return
    }
    if (frame.kind === 'term_exit') this.on.terminal?.({ terminalId: frame.terminalId, exitCode: frame.exitCode })
  }

  private onCall(id: string, method: string, params: unknown): void {
    const handle = this.on.call
    if (!handle) return
    const ws = this.ws
    if (method === CANCEL_CALL_METHOD) {
      const target = asObj(params).id
      if (typeof target === 'string') this.incoming.get(target)?.abort()
      return
    }
    const answer = (frame: Record<string, unknown>) => {
      if (ws && this.ws === ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify({ kind: 'res', id, ...frame }))
    }
    const refuse = (message: string, code: string = 'internal', retryable = false) =>
      answer({ ok: false, error: { code: ProtocolErrorCode.safeParse(code).success ? code : 'internal', message, retryable } })
    if (this.incoming.has(id)) return refuse('A call with this id is already running')
    if (this.incoming.size >= MAX_INCOMING_CALLS) return refuse('Too many calls at once; try again shortly', 'internal', true)
    const ctl = new AbortController()
    this.incoming.set(id, ctl)
    void handle(method, params, ctl.signal)
      .then(
        (result) => answer({ ok: true, result: result ?? null }),
        (err: unknown) => {
          const e = asObj(err)
          refuse(typeof e.message === 'string' ? e.message : 'The hub could not answer', typeof e.code === 'string' ? e.code : 'internal', e.retryable === true)
        },
      )
      .finally(() => {
        if (this.incoming.get(id) === ctl) this.incoming.delete(id)
      })
  }

  private abortIncoming(): void {
    for (const ctl of this.incoming.values()) ctl.abort()
    this.incoming.clear()
  }

  private failAll(reason: string): void {
    this.pending.rejectAll(linkError(`${reason} before the machine answered; it may or may not have done this`, false, { reason: 'dropped' }))
  }

  private lost(ws: WebSocket, reason: string, detail = reason, cause: LinkLoss = 'lost'): void {
    if (this.ws !== ws) return
    this.detach(ws)
    this.ws = null
    const wasReady = this.ready
    this.ready = false
    if (wasReady && this.settling) this.shortLived++
    this.settling = false
    this.clearTimers()
    this.failAll('The link dropped')
    if (this.closed) return
    if (wasReady) this.on.down?.(reason, detail)
    if (this.opts.redials !== undefined && (this.attempt >= this.opts.redials || this.shortLived >= this.opts.redials)) {
      this.on.gaveUp?.(reason, cause)
      return
    }
    const delay = Math.min(this.opts.maxBackoffMs ?? 5000, 200 * 2 ** this.attempt++)
    this.reconnectTimer = setTimeout(() => this.connect(), delay)
  }

  private detach(ws: WebSocket | null): void {
    if (!ws) return
    this.abortIncoming()
    ws.removeAllListeners()
    ws.on('error', () => {})
    try {
      ws.terminate()
    } catch {}
  }

  private clearTimers(): void {
    clearTimeout(this.reconnectTimer)
    clearTimeout(this.handshakeTimer)
    clearTimeout(this.stableTimer)
    this.reconnectTimer = undefined
    this.handshakeTimer = undefined
  }
}
