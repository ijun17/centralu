import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { isObj } from '../kernel/json-value.js'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import {
  CANCEL_CALL_METHOD,
  MIN_SUPPORTED_VERSION,
  PROTOCOL_VERSION,
  ProtocolErrorCode,
  type HostBuild,
  type HostHandover,
  type HostLogon,
  type RpcAnswer,
  type NormalizedEvent,
  type ProtocolError,
  parseClientFrame,
  SHOWS_MINIAPP_NAMES,
  SHOWS_HOST_REQUESTS,
  handledMethodName,
  errorMessage,
} from '@cc/protocol'
import { EventLog, type LoggedEvent } from './event-log.js'
import { createHttpHandler, sameSecret, type HttpGate } from './http.js'
import { nextPort, OwnPort, type AskAround } from './own-port.js'
import { bridgeRefusal, bridgeSessionOf } from './bridge-token.js'
import type { AllowedPrograms } from './allowed-programs.js'
import { isLimitedToken } from './limited-token.js'
import { conditionalRight, limitedRefusal, type MethodRights, type RightsHost } from './method-rights.js'
import { sessionOfToken } from './session-token.js'
import { CREDENTIAL_FILE_UNREADABLE, credentialProof, hostProof } from './host-proof.js'
import { isFullCredential, isHandoverCredential, type CredentialsRead, type FullCredential, type KeyCredential } from '../lifecycle/serve-credentials.js'
import { LINK_AUTH_MARKER, linkAddressOfSocket } from './link-keys.js'
import { answerKeyProve, HostSigningKey, verifyKeyHello, type KeyProve } from './link-proof.js'
import { WindowTabs, type HeldCredential } from './window-tabs.js'
import { DrainCut, type Drain } from '../drain.js'
import { peerAnswer, rpcError } from '../kernel/rpc-error.js'

export type RpcContext = {
  client: number
  rights: 'full' | 'limited'
  label?: string | null
  covered?: boolean
  session?: string
  window?: true
  signal?: AbortSignal
}

export type CallContext = Omit<RpcContext, 'rights'> & { rights?: RpcContext['rights'] }

export type RequestFrom = { client: string | null; session?: string }

export type RpcHandler = (method: string, params: unknown, ctx?: RpcContext) => Promise<unknown>

export const DEFAULT_ALLOWED_ORIGINS = [
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
] as const

export function parseAllowedOrigins(raw: string | undefined): string[] | undefined {
  const parsed = raw
    ?.split(',')
    .map((o) => o.trim())
    .filter((o) => o !== '')
  return parsed?.length ? parsed : undefined
}

export type HostServerOptions = {
  port: number
  servedBy?: 'serve'
  nextPorts?: { around: AskAround | null }
  token: string
  fullCredentials?: () => readonly FullCredential[] | CredentialsRead
  credentialSweepMs?: number
  onFullHello?: (credential: FullCredential | KeyCredential) => void
  programs?: Pick<AllowedPrograms, 'all' | 'holding'>
  onProgramsConnected?: () => void
  onRpc: RpcHandler
  allowedOrigins?: readonly string[]
  http?: HttpGate
  handshakeTimeoutMs?: number
  maxPendingHandshakes?: number
  maxFrameBytes?: number
  maxBufferedBytes?: number
  replayBudgetBytes?: number
  closeGraceMs?: number
  build?: HostBuild
  elevated?: () => boolean | null
  logon?: () => HostLogon | null
  handover?: () => HostHandover | null
  updateContinued?: () => { sessionId: string; at: number }[]
  onClientGone?: (client: number) => void
  onAsk?: (
    method: string,
    params: unknown,
    from: RequestFrom,
    signal: AbortSignal,
  ) => Promise<unknown>
  rights: MethodRights
  rightsHost?: RightsHost
  knowsSession?: (sessionId: string) => boolean
  onShowing?: (count: number) => void
  drain?: Drain
  callLabel?: (method: string, params: unknown) => string
}

export const TRANSPORT_LIMITS = {
  handshakeTimeoutMs: 10_000,
  maxPendingHandshakes: 16,
  maxFrameBytes: 100 * 1024 * 1024,
  maxHelloFrameBytes: 64 * 1024,
  maxBufferedBytes: 64 * 1024 * 1024,
  replayBudgetBytes: 16 * 1024 * 1024,
  closeGraceMs: 250,
} as const

const PRE_HELLO_SLACK_BYTES = 1024

type ReverseCall = { resolve: (v: unknown) => void; reject: (e: Error) => void }

export const REVERSE_CALL_TIMEOUT_MS = 30 * 60_000

const CLOSE_GOING_AWAY = 1001
const CLOSE_AUTH = 4001

function elevatedField(elevated: boolean | null | undefined): { elevated?: boolean } {
  return typeof elevated === 'boolean' ? { elevated } : {}
}

function rawBytes(raw: RawData): number {
  if (Array.isArray(raw)) return raw.reduce((n, b) => n + b.length, 0)
  return raw.byteLength
}

function frameOverhead(payloadBytes: number): number {
  return payloadBytes < 126 ? 2 : payloadBytes < 65_536 ? 4 : 10
}

function wireBytes(frame: string): number {
  const n = Buffer.byteLength(frame)
  return n + frameOverhead(n)
}

export class HostServer {
  readonly log: EventLog
  private wss: WebSocketServer
  private http: Server
  private clients = new Set<WebSocket>()
  private showing = new Set<WebSocket>()
  private limitedOnes = new Set<WebSocket>()
  private miniappNamed = new Set<WebSocket>()
  private programOf = new Map<WebSocket, string>()
  private lastClient = 0
  private handshakeTimers = new Map<WebSocket, ReturnType<typeof setTimeout>>()
  private fullBy = new Map<WebSocket, HeldCredential>()
  private tabOf = new Map<WebSocket, string>()
  private readonly tabs = new WindowTabs((code) => this.endTab(code))
  private port = 0
  private readonly ownPort: OwnPort
  private hubLinks = new Set<WebSocket>()
  private readonly signing: HostSigningKey
  private sweepTimer: ReturnType<typeof setInterval> | undefined
  private byClient = new Map<number, WebSocket>()
  private calls = new Map<WebSocket, Map<string, ReverseCall>>()
  private incoming = new Map<WebSocket, Map<string, AbortController>>()
  private lastCall = 0
  private closing: Promise<void> | null = null
  private readonly limits: {
    handshakeTimeoutMs: number
    maxPendingHandshakes: number
    maxFrameBytes: number
    maxBufferedBytes: number
    replayBudgetBytes: number
    closeGraceMs: number
  }
  private listenError: ((err: Error) => void) | null = null
  private readonly allowedOrigins: ReadonlySet<string>
  private readonly loggedRejections = new Set<string>()
  private static readonly MAX_LOGGED_REJECTIONS = 64

  constructor(private opts: HostServerOptions) {
    if (!opts.token.trim()) throw rpcError('Host token must not be empty')
    this.signing = new HostSigningKey(opts.token)
    this.allowedOrigins = new Set(opts.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS)
    const maxBufferedBytes = opts.maxBufferedBytes ?? TRANSPORT_LIMITS.maxBufferedBytes
    this.limits = {
      handshakeTimeoutMs: opts.handshakeTimeoutMs ?? TRANSPORT_LIMITS.handshakeTimeoutMs,
      maxPendingHandshakes: opts.maxPendingHandshakes ?? TRANSPORT_LIMITS.maxPendingHandshakes,
      maxFrameBytes: opts.maxFrameBytes ?? TRANSPORT_LIMITS.maxFrameBytes,
      maxBufferedBytes,
      replayBudgetBytes: Math.min(opts.replayBudgetBytes ?? TRANSPORT_LIMITS.replayBudgetBytes, maxBufferedBytes),
      closeGraceMs: opts.closeGraceMs ?? TRANSPORT_LIMITS.closeGraceMs,
    }
    if (opts.fullCredentials) {
      this.sweepTimer = setInterval(() => {
        const read = this.credentialRead()
        if (this.fullBy.size > 0 && read) this.sweepWithdrawn(read)
      }, opts.credentialSweepMs ?? 1000)
      this.sweepTimer.unref?.()
    }
    this.log = new EventLog(2000, this.limits.replayBudgetBytes)
    this.ownPort = new OwnPort(opts.http)
    this.http = createServer(createHttpHandler(this.ownPort))
    this.wss = new WebSocketServer({
      server: this.http,
      maxPayload: this.limits.maxFrameBytes,
      verifyClient: (info, done) => {
        if (this.port === 0) return done(false, 503, 'the host is not listening yet')
        if (this.handshakeTimers.size >= this.limits.maxPendingHandshakes) return done(false, 503, 'too many connections waiting for hello')
        const origin = info.req.headers.origin
        const ok = this.originAllowed(origin)
        if (!ok) {
          const key = origin ?? ''
          if (!this.loggedRejections.has(key)) {
            if (this.loggedRejections.size >= HostServer.MAX_LOGGED_REJECTIONS) this.loggedRejections.clear()
            this.loggedRejections.add(key)
            console.error(
              `[agent-host] origin rejected: ${origin ?? '(none)'} — ` +
                `allowed: ${[...this.allowedOrigins].join(', ')}. ` +
                `To add one: CC_HOST_ALLOWED_ORIGINS='${origin ?? ''}'`,
            )
          }
        }
        done(ok, 403, 'forbidden origin')
      },
    })
    this.wss.on('connection', (ws, req) => this.onConnection(ws, req))
    this.wss.on('error', (err) => this.listenError?.(err))
  }

  private originAllowed(origin: string | undefined): boolean {
    if (origin === undefined || origin === '') return true
    if (origin === 'null') return false
    return this.allowedOrigins.has(origin)
  }

  async listen(): Promise<number> {
    const { port: first, nextPorts, servedBy } = this.opts
    for (let port: number | null = first, last = first; ; last = port, port = nextPorts ? nextPort(first, port) : null) {
      if (port === null) throw new Error(portInUseMessage(first, servedBy, last - first))
      const held = await this.hold(port)
      if (held === null) continue
      if (!nextPorts?.around || (await this.ownPort.isOwn(held, nextPorts.around))) return (this.port = held)
      await this.letGo()
    }
  }

  private letGo(): Promise<void> {
    return new Promise((r) => {
      this.http.close(() => r())
      this.http.closeAllConnections()
    })
  }

  private hold(port: number): Promise<number | null> {
    return new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        this.listenError = null
        this.http.removeListener('listening', onListening)
        if (err.code === 'EADDRINUSE' || (this.opts.nextPorts && err.code === 'EACCES')) return resolve(null)
        reject(err)
      }
      const onListening = () => {
        this.listenError = null
        this.http.removeListener('error', onError)
        const addr = this.http.address()
        resolve(typeof addr === 'object' && addr ? addr.port : port)
      }
      this.listenError = onError
      this.http.once('error', onError)
      this.http.once('listening', onListening)
      this.http.listen(port, '127.0.0.1')
    })
  }

  close(): Promise<void> {
    this.closing ??= this.shutdown()
    return this.closing
  }

  private async shutdown(): Promise<void> {
    clearInterval(this.sweepTimer)
    for (const timer of this.handshakeTimers.values()) clearTimeout(timer)
    this.handshakeTimers.clear()
    const sockets = [...this.wss.clients]
    const gone = sockets.map((c) =>
      c.readyState === c.CLOSED ? Promise.resolve() : new Promise<void>((r) => c.once('close', () => r())),
    )
    for (const c of sockets) c.close(CLOSE_GOING_AWAY, 'host shutting down')
    const cut = setTimeout(() => {
      for (const c of sockets) c.terminate()
    }, this.limits.closeGraceMs)
    await Promise.all(gone)
    clearTimeout(cut)
    this.clients.clear()
    const httpClosed = new Promise<void>((r) => this.http.close(() => r()))
    this.http.closeAllConnections()
    await new Promise<void>((r) => this.wss.close(() => r()))
    await httpClosed
  }

  broadcast(event: NormalizedEvent): void {
    const entry = this.log.append(event)
    for (const ws of this.clients) if (this.sees(ws, entry)) this.sendTo(ws, this.frameFor(ws, entry))
  }

  private sees(ws: WebSocket, event: LoggedEvent): boolean {
    return !(this.limitedOnes.has(ws) && (event.type === 'host_request' || event.type === 'host_request_resolved'))
  }

  tellHubs(event: NormalizedEvent): void {
    const entry = this.log.append(event)
    for (const ws of this.hubLinks) this.sendTo(ws, this.frameFor(ws, entry))
  }

  private frameFor(ws: WebSocket, entry: LoggedEvent): string {
    return this.miniappNamed.has(ws) ? entry.miniappNamed : entry.frame
  }

  get clientCount(): number {
    return this.clients.size
  }

  connectedPrograms(): ReadonlySet<string> {
    return new Set(this.programOf.values())
  }

  closeProgram(id: string): void {
    for (const [ws, of] of this.programOf) if (of === id) this.refuse(ws, CLOSE_AUTH, 'credential withdrawn')
  }

  showsHostRequests(): boolean {
    return this.showing.size > 0
  }

  openTab(client: number): string {
    const ws = this.byClient.get(client)
    if (!ws || !this.showing.has(ws) || this.tabOf.has(ws)) throw rpcError('Only a Centralu window can open the dev tab')
    return `port=${this.port}&code=${this.tabs.code(this.fullBy.get(ws))}`
  }

  private endTab(code: string): void {
    console.error('[agent-host] a second page came with the code of a dev tab; both were refused')
    for (const [ws, of] of this.tabOf) if (of === code) this.refuse(ws, CLOSE_AUTH, 'opened by another page')
  }

  get streamEpoch(): string {
    return this.log.streamEpoch
  }

  pushTerminal(frame: { terminalId: string; data?: string; exitCode?: number | null }): void {
    const payload =
      frame.data !== undefined
        ? { kind: 'term', terminalId: frame.terminalId, data: frame.data }
        : { kind: 'term_exit', terminalId: frame.terminalId, exitCode: frame.exitCode ?? null }
    const json = JSON.stringify(payload)
    for (const ws of this.clients) this.sendTo(ws, json)
  }

  private sendTo(ws: WebSocket, frame: string): boolean {
    if (ws.readyState !== ws.OPEN) return false
    if (ws.bufferedAmount > this.limits.maxBufferedBytes) {
      console.error(
        `[agent-host] a client stopped reading (${ws.bufferedAmount} bytes waiting); dropping its socket, it will resync when it reconnects`,
      )
      this.clients.delete(ws)
      ws.terminate()
      return false
    }
    ws.send(frame)
    return true
  }

  private sweepWithdrawn(read: CredentialsRead): void {
    for (const [ws, held] of this.fullBy) {
      if (credentialStands(read, held)) continue
      this.fullBy.delete(ws)
      this.hubLinks.delete(ws)
      this.refuse(ws, CLOSE_AUTH, read.unreadable ? CREDENTIAL_FILE_UNREADABLE : 'credential withdrawn')
    }
  }

  private credentialRead(): CredentialsRead | null {
    const r = this.opts.fullCredentials?.()
    if (!r) return null
    if ('unreadable' in r) return r
    return { full: [...r], open: [...r], unreadable: null, keys: [], openKeys: [] }
  }

  private refuse(ws: WebSocket, code: number, reason: string): void {
    ws.close(code, reason)
    setTimeout(() => ws.terminate(), this.limits.closeGraceMs).unref()
  }

  private onConnection(ws: WebSocket, req: IncomingMessage): void {
    let authed = false
    let bridgeOf: string | null = null
    let limited = false
    let session: string | undefined
    let label: string | null = null
    const leaving = new AbortController()
    let proved = false
    let keyProve: KeyProve | null = null
    const client = ++this.lastClient
    this.handshakeTimers.set(
      ws,
      setTimeout(() => {
        if (!authed) this.refuse(ws, CLOSE_AUTH, 'auth timeout')
      }, this.limits.handshakeTimeoutMs),
    )
    let preHelloBytes = 0
    const countPreHello = (chunk: Buffer) => {
      preHelloBytes += chunk.length
      if (preHelloBytes > TRANSPORT_LIMITS.maxHelloFrameBytes + PRE_HELLO_SLACK_BYTES) req.socket.destroy()
    }
    req.socket.on('data', countPreHello)

    ws.on('message', async (raw) => {
      if (ws.readyState !== ws.OPEN) return
      if (!authed && rawBytes(raw) > TRANSPORT_LIMITS.maxHelloFrameBytes) return this.refuse(ws, CLOSE_AUTH, 'not a hello')
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(String(raw))
      } catch {
        if (!authed) return this.refuse(ws, CLOSE_AUTH, 'not a hello')
        return this.sendError(ws, null, { code: 'internal', message: 'Malformed JSON', retryable: false })
      }
      const frame = parseClientFrame(parsedJson)
      if (!frame.success) {
        if (!authed) return this.refuse(ws, CLOSE_AUTH, 'not a hello')
        const f = parsedJson as { kind?: unknown; id?: unknown } | null
        const call = f?.kind === 'res' && typeof f.id === 'string' && bridgeOf === null && !limited ? this.calls.get(ws)?.get(f.id) : undefined
        if (call) return call.reject(rpcError('The other side answered in a form this host does not read'))
        return this.sendError(ws, null, { code: 'internal', message: 'Unknown frame', retryable: false })
      }

      if (frame.data.kind === 'prove') {
        if (authed) return
        if (proved) return this.refuse(ws, CLOSE_AUTH, 'not a hello')
        proved = true
        const ask = frame.data
        const read = this.credentialRead()
        if (ask.key !== undefined && read) {
          const answer = answerKeyProve({
            signing: this.signing,
            nonce: ask.nonce,
            keyId: ask.key,
            entry: (read.openKeys ?? []).find((k) => k.id === ask.key),
            address: linkAddressOfSocket(req.socket.localAddress, req.socket.localPort),
          })
          if ('refused' in answer) return this.refuse(ws, CLOSE_AUTH, answer.refused === 'withdrawn' ? 'credential withdrawn' : 'not a hello')
          keyProve = answer.pending
          this.sendTo(ws, JSON.stringify({ kind: 'proof', nonce: ask.nonce, mac: hostProof(this.opts.token, ask.nonce), ...answer.fields }))
          return
        }
        const named = ask.credential ? [...(read?.open ?? []), ...(this.opts.programs?.all() ?? [])].find((c) => c.id === ask.credential) : undefined
        if (ask.credential && !named && read?.unreadable) return this.refuse(ws, CLOSE_AUTH, CREDENTIAL_FILE_UNREADABLE)
        const mac = named ? credentialProof(named.verifier, ask.nonce) : hostProof(this.opts.token, ask.nonce)
        this.sendTo(ws, JSON.stringify({ kind: 'proof', nonce: ask.nonce, mac }))
        return
      }

      if (frame.data.kind === 'hello') {
        if (authed) return
        const proven = keyProve
        keyProve = null
        const listed = this.credentialRead()
        const byKey = frame.data.token === LINK_AUTH_MARKER
        const keyMatch = byKey && listed ? verifyKeyHello({ signing: this.signing, pending: proven, auth: frame.data.auth, keys: listed.keys ?? [] }) : null
        const match = listed && !byKey ? isFullCredential(listed.full, frame.data.token) : null
        const entering = this.tabs.enter(frame.data.token)
        const tab = entering && (!listed || (!listed.unreadable && entering.credential && credentialStands(listed, entering.credential))) ? entering : null
        const full = tab !== null || (byKey ? keyMatch !== null : listed ? match !== null : sameSecret(frame.data.token, this.opts.token))
        if (listed) this.sweepWithdrawn(listed)
        if (byKey && !full) return this.refuse(ws, CLOSE_AUTH, listed?.unreadable ? CREDENTIAL_FILE_UNREADABLE : 'bad token')
        const program = full ? null : (this.opts.programs?.holding(frame.data.token) ?? null)
        if (program) limited = true
        else if (!full) {
          limited = isLimitedToken(this.opts.token, frame.data.token)
          if (!limited && listed) limited = isHandoverCredential(listed.full, frame.data.token) !== null
          if (!limited) {
            const of = sessionOfToken(this.opts.token, frame.data.token)
            if (of !== null && (this.opts.knowsSession?.(of) ?? true)) {
              limited = true
              session = of
            }
          }
          if (!limited) bridgeOf = bridgeSessionOf(this.opts.token, frame.data.token)
          if (!limited && bridgeOf === null) {
            this.refuse(ws, CLOSE_AUTH, listed?.unreadable ? CREDENTIAL_FILE_UNREADABLE : 'bad token')
            return
          }
        }
        if (frame.data.protocolVersion !== PROTOCOL_VERSION) {
          this.sendError(ws, null, {
            code: 'version_mismatch',
            message: versionMismatchMessage(PROTOCOL_VERSION, frame.data.protocolVersion, this.opts.build?.version),
            retryable: false,
            data: { protocolVersion: PROTOCOL_VERSION, ...(this.opts.build?.version ? { version: this.opts.build.version } : {}) },
          })
          this.refuse(ws, 4002, 'version mismatch')
          return
        }
        const entered = match ?? keyMatch
        if (entered) {
          try {
            this.opts.onFullHello?.(entered)
          } catch (e) {
            console.error(`[agent-host] a full hello could not be recorded: ${e instanceof Error ? e.message : String(e)}`)
          }
        }
        authed = true
        req.socket.off('data', countPreHello)
        clearTimeout(this.handshakeTimers.get(ws))
        this.handshakeTimers.delete(ws)
        if (bridgeOf !== null) {
          this.sendTo(ws, this.helloOk(false))
          return
        }
        this.clients.add(ws)
        this.byClient.set(client, ws)
        if (match) {
          this.fullBy.set(ws, { id: match.id })
          if (match.label.startsWith('hub:')) this.hubLinks.add(ws)
        }
        if (keyMatch) {
          this.fullBy.set(ws, { id: keyMatch.id, publicKey: keyMatch.publicKey })
          if (keyMatch.label.startsWith('hub:')) this.hubLinks.add(ws)
        }
        if (tab) {
          this.tabOf.set(ws, tab.code)
          if (tab.credential) this.fullBy.set(ws, tab.credential)
        }
        label = program?.name ?? (frame.data.client?.trim().slice(0, 60) || null)
        if (!limited && !this.hubLinks.has(ws) && frame.data.shows?.includes(SHOWS_HOST_REQUESTS)) {
          this.showing.add(ws)
          this.opts.onShowing?.(this.showing.size)
        }
        if (limited) this.limitedOnes.add(ws)
        if (frame.data.shows?.includes(SHOWS_MINIAPP_NAMES)) this.miniappNamed.add(ws)
        this.greet(ws, frame.data.afterSeq ?? 0, frame.data.streamEpoch, limited)
        if (program) {
          this.programOf.set(ws, program.id)
          this.opts.onProgramsConnected?.()
        }
        return
      }

      if (!authed) {
        this.refuse(ws, CLOSE_AUTH, 'not authed')
        return
      }

      if (frame.data.kind === 'res') {
        if (bridgeOf === null && !limited) this.answered(ws, frame.data)
        return
      }

      const { params, id } = frame.data
      const method = handledMethodName(frame.data.method)
      if (method === CANCEL_CALL_METHOD) {
        const target = isObj(params) && typeof params.id === 'string' ? params.id : null
        if (target !== null) this.incoming.get(ws)?.get(target)?.abort()
        return
      }
      if (bridgeOf !== null) {
        const refusal = bridgeRefusal(bridgeOf, method, params)
        if (refusal !== null) return this.sendError(ws, id, { code: 'internal', message: refusal, retryable: false })
      }
      if (limited) {
        const refusal = limitedRefusal(this.opts.rights, method, params, this.opts.rightsHost ?? null, session)
        if (refusal?.rights === 'asks' && this.opts.onAsk) {
          try {
            const result = await this.opts.onAsk(
              method,
              params,
              { client: label, ...(session ? { session } : {}) },
              leaving.signal,
            )
            this.sendTo(ws, JSON.stringify({ kind: 'res', id, ok: true, result }))
          } catch (err) {
            const data: unknown = err !== null && typeof err === 'object' && 'data' in err ? err.data : undefined
            this.sendError(ws, id, { code: 'internal', message: errorMessage(err), retryable: err instanceof DrainCut, ...(data !== undefined ? { data } : {}) })
          }
          return
        }
        if (refusal !== null) {
          console.error(`[agent-host] refused ${JSON.stringify(method)} to a connection holding the limited credential (${refusal.rights})${method === 'host.systemEnding' ? ': a launcher older than this host sends the system-ending notice with it, so that end is not noted until the launcher is updated (#1970)' : ''}`)
          return this.sendError(ws, id, { code: 'internal', message: refusal.message, retryable: false, data: { refused: 'rights', rights: refusal.rights } })
        }
      }
      const withdrawn = new AbortController()
      const onLeave = () => withdrawn.abort()
      leaving.signal.addEventListener('abort', onLeave, { once: true })
      let calls = this.incoming.get(ws)
      if (!calls) this.incoming.set(ws, (calls = new Map<string, AbortController>()))
      calls.set(id, withdrawn)
      try {
        const covered = limited && conditionalRight(this.opts.rights, method)
        const run = () =>
          this.opts.onRpc(method, params, {
            client,
            rights: limited ? 'limited' : 'full',
            label,
            ...(covered ? { covered: true } : {}),
            ...(session ? { session } : {}),
            ...(this.showing.has(ws) ? { window: true as const } : {}),
            signal: withdrawn.signal,
          })
        const result = await (this.opts.drain ? this.opts.drain.track(`rpc ${this.opts.callLabel?.(method, params) ?? method}`, run) : run())
        this.sendTo(ws, JSON.stringify({ kind: 'res', id, ok: true, result }))
      } catch (err) {
        const e = err as Error & { code?: unknown; retryable?: unknown; data?: unknown }
        this.sendError(ws, id, {
          code: errorCode(e.code),
          message: e.message ?? 'Unknown error',
          retryable: err instanceof DrainCut || e.retryable === true,
          ...(e.data !== undefined ? { data: e.data } : {}),
        })
      } finally {
        calls.delete(id)
        leaving.signal.removeEventListener('abort', onLeave)
      }
    })

    let gone = false
    const forget = () => {
      clearTimeout(this.handshakeTimers.get(ws))
      this.handshakeTimers.delete(ws)
      this.clients.delete(ws)
      this.fullBy.delete(ws)
      this.tabOf.delete(ws)
      this.hubLinks.delete(ws)
      if (this.showing.delete(ws)) this.opts.onShowing?.(this.showing.size)
      this.limitedOnes.delete(ws)
      this.miniappNamed.delete(ws)
      if (this.programOf.delete(ws)) this.opts.onProgramsConnected?.()
      leaving.abort()
      if (this.byClient.get(client) === ws) this.byClient.delete(client)
      this.failCalls(ws, 'The connection ended before it answered')
      this.incoming.delete(ws)
      if (!authed || gone) return
      gone = true
      this.opts.onClientGone?.(client)
    }
    ws.on('close', forget)
    ws.on('error', forget)
  }

  call(client: number, method: string, params: unknown, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<unknown> {
    const ws = this.byClient.get(client)
    const notOpen = () => rpcError('That connection is not open', 'internal', { retryable: true, data: { reason: 'unreachable' } })
    if (!ws || ws.readyState !== ws.OPEN) return Promise.reject(notOpen())
    if (opts.signal?.aborted) return Promise.reject(rpcError('The call was cancelled', 'internal'))
    const id = `h${++this.lastCall}`
    const within = opts.timeoutMs ?? REVERSE_CALL_TIMEOUT_MS
    let pending = this.calls.get(ws)
    if (!pending) this.calls.set(ws, (pending = new Map<string, ReverseCall>()))
    const calls = pending
    return new Promise((resolve, reject) => {
      const done = () => {
        calls.delete(id)
        clearTimeout(timer)
        opts.signal?.removeEventListener('abort', onAbort)
      }
      const withdraw = () => this.sendTo(ws, JSON.stringify({ kind: 'rpc', id: `h${++this.lastCall}`, method: CANCEL_CALL_METHOD, params: { id } }))
      const onAbort = () => {
        if (!calls.has(id)) return
        done()
        withdraw()
        reject(rpcError('The call was cancelled', 'internal'))
      }
      const timer = setTimeout(() => {
        if (!calls.has(id)) return
        done()
        withdraw()
        reject(rpcError(`The other side did not answer ${method} in time`, 'internal', { retryable: true, data: { reason: 'no_answer', within } }))
      }, within)
      calls.set(id, {
        resolve: (v) => {
          done()
          resolve(v)
        },
        reject: (e) => {
          done()
          reject(e)
        },
      })
      opts.signal?.addEventListener('abort', onAbort, { once: true })
      if (!this.sendTo(ws, JSON.stringify({ kind: 'rpc', id, method, params }))) {
        done()
        reject(notOpen())
      }
    })
  }

  private answered(ws: WebSocket, a: RpcAnswer): void {
    const call = this.calls.get(ws)?.get(a.id)
    if (!call) return
    if (a.ok) return call.resolve(a.result)
    const e = a.error
    call.reject(peerAnswer(rpcError(e?.message ?? 'The other side refused the call', e?.code ?? 'internal', { retryable: e?.retryable === true, ...(e?.data !== undefined ? { data: e.data } : {}) })))
  }

  private failCalls(ws: WebSocket, why: string): void {
    const pending = this.calls.get(ws)
    if (!pending) return
    this.calls.delete(ws)
    for (const call of [...pending.values()]) call.reject(rpcError(why, 'internal', { retryable: false, data: { reason: 'dropped' } }))
  }

  private helloOk(resyncRequired: boolean, limited = false): string {
    return JSON.stringify({
      kind: 'hello_ok',
      protocolVersion: PROTOCOL_VERSION,
      resyncRequired,
      currentSeq: this.log.currentSeq,
      streamEpoch: this.log.streamEpoch,
      ...(this.opts.build ? { build: { oldest: MIN_SUPPORTED_VERSION, ...this.opts.build } } : {}),
      ...elevatedField(this.opts.elevated?.()),
      ...(this.opts.logon?.() ? { logon: this.opts.logon() } : {}),
      ...(this.opts.handover?.() ? { handover: this.opts.handover() } : {}),
      ...(this.opts.updateContinued ? { updateContinued: this.opts.updateContinued() } : {}),
      ...(limited ? { rights: 'limited' as const } : {}),
      miniappNames: true as const,
      takesSecrets: true as const,
      takesSignInKey: true as const,
    })
  }

  private greet(ws: WebSocket, afterSeq: number, streamEpoch: string | undefined, limited: boolean): void {
    const window = this.log.since(afterSeq, streamEpoch)
    const hub = this.hubLinks.has(ws)
    const frames = window.events.filter((e) => (hub || e.type !== 'host_credential_used') && this.sees(ws, e)).map((e) => this.frameFor(ws, e))
    let bytes = ws.bufferedAmount + wireBytes(this.helloOk(window.resyncRequired, limited))
    for (const f of frames) bytes += wireBytes(f)
    if (bytes > this.limits.replayBudgetBytes) {
      this.sendTo(ws, this.helloOk(true, limited))
      return
    }
    this.sendTo(ws, this.helloOk(window.resyncRequired, limited))
    for (const f of frames) this.sendTo(ws, f)
  }

  private sendError(ws: WebSocket, id: string | null, error: ProtocolError): void {
    this.sendTo(ws, JSON.stringify({ kind: 'res', id: id ?? '0', ok: false, error }))
  }
}

function credentialStands(read: CredentialsRead, held: HeldCredential): boolean {
  if (held.publicKey === undefined) return read.open.some((c) => c.id === held.id)
  return (read.openKeys ?? []).some((k) => k.id === held.id && k.publicKey === held.publicKey)
}

export function versionMismatchMessage(server: number, client: number, hostVersion?: string): string {
  const host = hostVersion ? `Centralu ${hostVersion}` : 'This host'
  const which =
    server < client
      ? 'The host is older: update Centralu where the host runs (npm i -g centralu), then restart it.'
      : 'This window is older: update Centralu on this computer.'
  return `Protocol version mismatch: ${host} speaks protocol ${server}, this window speaks protocol ${client}. ${which}`
}

function errorCode(raw: unknown): ProtocolError['code'] {
  const known = ProtocolErrorCode.safeParse(raw)
  return known.success ? known.data : 'internal'
}

export function portInUseMessage(port: number, servedBy?: 'serve', above = 0): string {
  if (servedBy === 'serve') {
    return (
      `Port ${port} is already in use${above > 0 ? `, and so are the ${above} above it` : ''}.\n` +
      `  · Another program listens on 127.0.0.1:${port}; on Windows this is often WSL (wslrelay.exe) relaying a Centralu inside a distro\n` +
      `  · To use another port: centralu serve --port <n> (it is kept for the next start)`
    )
  }
  return (
    `Port ${port} is already in use.\n` +
    `  · If a host is already running, just use it (start only the UI)\n` +
    `  · To clean up a leftover process: lsof -ti:${port} | xargs kill\n` +
    `  · To use another port: pnpm host --port ${port + 1}`
  )
}
