import type { CallToolResult } from '@modelcontextprotocol/client'
import { APP_VIEWS_LIVE_PER_SESSION, appLabel, type NormalizedEvent, sameApp } from '@cc/protocol'
import { invalidReason, resourceUriOf, type MiniappCallOutcome, type MiniappRef, type Miniapps } from '../runtime/runtime.js'
import type { ViewHost } from './view-host.js'
import { rpcError } from '../../kernel/rpc-error.js'

type MiniappViewEvent = Extract<NormalizedEvent, { type: 'miniapp_view' }>

export type InlineLimits = {
  livePerSession: number
  keptPerSession: number
  keptCallMax: number
  keptTotalMax: number
}

const DEFAULT_INLINE_LIMITS: InlineLimits = {
  livePerSession: APP_VIEWS_LIVE_PER_SESSION,
  keptPerSession: 20,
  keptCallMax: 256 * 1024,
  keptTotalMax: 8 * 1024 * 1024,
}

type InlineView = {
  sessionId: string
  callId: string
  ref: MiniappRef
  tool: string
  uri: string
  instanceId: string | null
  openedAt: number
  toolInput: Record<string, unknown>
  toolResult: CallToolResult | null
  cancelled: string | null
  kept: boolean
  bytes: number
}

type ShownCall = {
  sessionId: string
  ref: MiniappRef
  tool: string
  args: Record<string, unknown>
  callId: Promise<string | null>
  outcome: Promise<MiniappCallOutcome>
}

export type SessionCalls = {
  onCall(listener: (c: ShownCall) => void): () => void
  onSessionGone(listener: (sessionId: string) => void): () => void
}

export type InlineViewsDeps = {
  rt: Miniapps
  views: ViewHost
  calls: SessionCalls
  emit: (e: MiniappViewEvent) => void
  log?: (line: string) => void
  limits?: Partial<InlineLimits>
}

export type ReopenedView = {
  instanceId: string
  appId: string
  projectId: string | null
  tool: string
  toolInput: Record<string, unknown>
  toolResult?: CallToolResult
  cancelled?: string
}

function refuse(message: string): never {
  throw rpcError(message)
}

export class InlineViews {
  private bySession = new Map<string, Map<string, InlineView>>()
  private byInstance = new Map<string, InlineView>()
  private stops: (() => void)[]
  private disposed = false
  private readonly log: (line: string) => void
  private readonly limits: InlineLimits
  private seq = 0
  private keptBytes = 0

  constructor(private deps: InlineViewsDeps) {
    this.log = deps.log ?? ((line) => console.error(line))
    this.limits = { ...DEFAULT_INLINE_LIMITS, ...deps.limits }
    this.stops = [
      deps.calls.onCall((c) => {
        this.onCall(c).catch((err: unknown) => this.log(`[mini apps] inline view failed: ${(err as Error)?.message ?? String(err)}`))
      }),
      deps.calls.onSessionGone((sessionId) => this.dropSession(sessionId)),
      deps.rt.onAppsChanged(() => this.recheckApps()),
    ]
  }

  close(instanceId: string): boolean {
    const v = this.byInstance.get(instanceId)
    if (!v) return false
    this.shut(v)
    return true
  }

  async reopen(sessionId: string, callId: string): Promise<ReopenedView> {
    const v = this.bySession.get(sessionId)?.get(callId)
    if (!v || !v.kept) refuse("This view's result is no longer kept. Open the mini app instead")
    if (!v.instanceId) {
      const gone = this.unavailable(v.ref)
      if (gone) refuse(gone)
      if (this.deps.rt.list().find((a) => sameApp(a, v.ref))?.status === 'failed') {
        refuse('This mini app stopped after failing repeatedly. Restart it, then reopen this view')
      }
      const refusal = await this.refusal(v.ref, v.uri)
      if (refusal) refuse(refusal)
      if (!v.instanceId) {
        let instanceId: string
        try {
          instanceId = this.deps.views.open(v.ref, v.uri).instanceId
        } catch {
          refuse('This mini app is no longer available')
        }
        v.instanceId = instanceId
        v.openedAt = ++this.seq
        this.byInstance.set(instanceId, v)
        this.capLive(v.sessionId, v)
      }
    }
    return {
      instanceId: v.instanceId!,
      appId: v.ref.appId,
      projectId: v.ref.projectId,
      tool: v.tool,
      toolInput: v.toolInput,
      ...(v.toolResult ? { toolResult: v.toolResult } : {}),
      ...(v.cancelled !== null ? { cancelled: v.cancelled } : {}),
    }
  }

  list(sessionId: string): { callId: string; appId: string; projectId: string | null; tool: string; kept: boolean; instanceId: string | null }[] {
    return [...(this.bySession.get(sessionId)?.values() ?? [])]
      .sort((a, b) => a.openedAt - b.openedAt)
      .map((v) => ({ callId: v.callId, appId: v.ref.appId, projectId: v.ref.projectId, tool: v.tool, kept: v.kept, instanceId: v.instanceId }))
  }

  owner(instanceId: string): { sessionId: string; callId: string; ref: MiniappRef; tool: string } | null {
    const v = this.byInstance.get(instanceId)
    return v ? { sessionId: v.sessionId, callId: v.callId, ref: v.ref, tool: v.tool } : null
  }

  adopt(v: { sessionId: string; callId: string; ref: MiniappRef; tool: string; uri: string; instanceId: string }): void {
    if (this.disposed || this.byInstance.has(v.instanceId)) return
    this.track({
      sessionId: v.sessionId,
      callId: v.callId,
      ref: { projectId: v.ref.projectId ?? null, appId: v.ref.appId },
      tool: v.tool,
      uri: v.uri,
      instanceId: v.instanceId,
      openedAt: ++this.seq,
      toolInput: {},
      toolResult: null,
      cancelled: null,
      kept: false,
      bytes: 0,
    })
  }

  dispose(): void {
    this.disposed = true
    for (const stop of this.stops) stop()
    for (const v of [...this.byInstance.values()]) this.shut(v)
    this.bySession.clear()
  }

  private async onCall(c: ShownCall): Promise<void> {
    const known = this.deps.rt.knownTools(c.ref, 'model') ?? (await this.deps.rt.tools(c.ref, 'model').catch(() => null))
    const def = known?.find((t) => t.name === c.tool)
    if (!def) return
    const ui = resourceUriOf(def)
    if (!ui.uri) return
    const callId = await c.callId
    const where = `${appLabel(c.ref)} ${c.tool}`
    if (!callId) {
      this.log(`[mini apps] ${where}: no conversation card matched this call — its view is not shown`)
      return
    }
    if (this.disposed) return
    const base = { type: 'miniapp_view', sessionId: c.sessionId, callId, appId: c.ref.appId, projectId: c.ref.projectId, tool: c.tool } as const

    const refusal = await this.refusal(c.ref, ui.uri)
    if (refusal) {
      this.log(`[mini apps] ${where}: view rejected — ${refusal}`)
      this.deps.emit({ ...base, phase: 'rejected', reason: refusal })
      return
    }
    let instanceId: string
    try {
      instanceId = this.deps.views.open(c.ref, ui.uri).instanceId
    } catch (err) {
      this.log(`[mini apps] ${where}: view not opened — ${(err as Error).message}`)
      return
    }
    const v: InlineView = {
      sessionId: c.sessionId,
      callId,
      ref: c.ref,
      tool: c.tool,
      uri: ui.uri,
      instanceId,
      openedAt: ++this.seq,
      toolInput: c.args,
      toolResult: null,
      cancelled: null,
      kept: true,
      bytes: 0,
    }
    this.track(v)
    this.keep(v)
    this.deps.emit({ ...base, phase: 'open', instanceId, toolInput: c.args })
    this.capLive(c.sessionId, v)

    const o = await c.outcome
    const claimed = o.result ? resultViewUri(o.result) : null
    if (claimed !== null && claimed !== ui.uri) {
      const reason = `This call's result points at ${claimed}, not at the screen its tool declares (${ui.uri})`
      this.log(`[mini apps] ${where}: view rejected — ${reason}`)
      this.shut(v)
      this.forget(v)
      this.deps.emit({ ...base, phase: 'rejected', reason })
      return
    }
    if (o.result) v.toolResult = o.result
    else v.cancelled = o.error ?? `The call ended without an answer (${o.status})`
    const kept = this.keep(v)
    if (o.result) this.deps.emit({ ...base, phase: 'result', toolResult: o.result, kept })
    else this.deps.emit({ ...base, phase: 'cancelled', reason: v.cancelled!, kept })
  }

  private keep(v: InlineView): boolean {
    this.keptBytes -= v.bytes
    v.bytes = 0
    if (v.kept) {
      const bytes = jsonLength(v.toolInput) + (v.toolResult ? jsonLength(v.toolResult) : 0) + (v.cancelled?.length ?? 0)
      if (bytes > this.limits.keptCallMax) {
        v.kept = false
        this.log(`[mini apps] ${v.ref.appId} ${v.tool}: this call's view is too large to keep for reopening (${bytes} characters)`)
      } else v.bytes = bytes
    }
    if (!v.kept) {
      v.toolInput = {}
      v.toolResult = null
    }
    this.keptBytes += v.bytes
    const mine = this.bySession.get(v.sessionId)
    if (mine) {
      const spare = [...mine.values()].filter((x) => !x.instanceId).sort((a, b) => a.openedAt - b.openedAt)
      while (mine.size > this.limits.keptPerSession && spare.length) this.forget(spare.shift()!)
    }
    if (this.keptBytes > this.limits.keptTotalMax) {
      const spare = [...this.bySession.values()]
        .flatMap((m) => [...m.values()])
        .filter((x) => !x.instanceId && x.bytes > 0)
        .sort((a, b) => a.openedAt - b.openedAt)
      while (this.keptBytes > this.limits.keptTotalMax && spare.length) this.forget(spare.shift()!)
    }
    return v.kept && !!this.bySession.get(v.sessionId)?.has(v.callId)
  }

  private forget(v: InlineView): void {
    const mine = this.bySession.get(v.sessionId)
    if (mine?.get(v.callId) !== v) return
    mine.delete(v.callId)
    if (mine.size === 0) this.bySession.delete(v.sessionId)
    this.keptBytes -= v.bytes
    v.bytes = 0
  }

  private capLive(sessionId: string, keep: InlineView): void {
    const open = [...(this.bySession.get(sessionId)?.values() ?? [])].filter((x) => x.instanceId).sort((a, b) => a.openedAt - b.openedAt)
    const n = this.limits.livePerSession
    for (const old of open.slice(0, Math.max(0, open.length - n))) {
      if (old === keep) continue
      this.shut(old)
      this.deps.emit({
        type: 'miniapp_view',
        sessionId,
        callId: old.callId,
        appId: old.ref.appId,
        projectId: old.ref.projectId,
        tool: old.tool,
        phase: 'closed',
        reason: `Only the ${n} most recent mini app views in a conversation stay open`,
      })
    }
  }

  private async refusal(ref: MiniappRef, uri: string): Promise<string | null> {
    let listed: { uri: string }[]
    try {
      listed = await this.deps.rt.listResources(ref)
    } catch (err) {
      return `Could not check this mini app's screens: ${(err as Error).message.split('\n')[0]}`
    }
    if (listed.some((r) => r.uri === uri)) return null
    return `This mini app does not serve ${uri}. A tool may only show its own mini app's screen`
  }

  private track(v: InlineView): void {
    let mine = this.bySession.get(v.sessionId)
    if (!mine) this.bySession.set(v.sessionId, (mine = new Map()))
    const prev = mine.get(v.callId)
    if (prev) {
      this.shut(prev)
      this.forget(prev)
      mine = this.bySession.get(v.sessionId) ?? new Map()
      this.bySession.set(v.sessionId, mine)
    }
    mine.set(v.callId, v)
    if (v.instanceId) this.byInstance.set(v.instanceId, v)
  }

  private shut(v: InlineView): void {
    if (!v.instanceId) return
    this.byInstance.delete(v.instanceId)
    this.deps.views.close(v.instanceId)
    v.instanceId = null
  }

  private unavailable(ref: MiniappRef): string | null {
    const info = this.deps.rt.list().find((a) => sameApp(a, ref))
    if (!info) return 'This mini app was removed'
    if (info.status === 'untrusted') return "This mini app's project is no longer trusted"
    if (info.status === 'invalid') return invalidReason(info)
    if (info.off === true) return 'This mini app was turned off on this computer'
    return null
  }

  private dropSession(sessionId: string): void {
    const mine = this.bySession.get(sessionId)
    if (!mine) return
    for (const v of [...mine.values()]) {
      this.shut(v)
      this.forget(v)
    }
    this.bySession.delete(sessionId)
  }

  private recheckApps(): void {
    if (this.byInstance.size === 0) return
    for (const v of [...this.byInstance.values()]) {
      const reason = this.unavailable(v.ref)
      if (!reason) continue
      this.shut(v)
      this.deps.emit({
        type: 'miniapp_view',
        sessionId: v.sessionId,
        callId: v.callId,
        appId: v.ref.appId,
        projectId: v.ref.projectId,
        tool: v.tool,
        phase: 'closed',
        reason,
      })
    }
  }
}

function jsonLength(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? 0
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function resultViewUri(result: CallToolResult): string | null {
  const meta = result._meta as { ui?: { resourceUri?: unknown }; 'ui/resourceUri'?: unknown } | undefined
  const raw = meta?.ui?.resourceUri ?? meta?.['ui/resourceUri']
  return raw === undefined || raw === null ? null : String(raw)
}

export function attachInlineViews(
  apps: { sessionAppsHub(): SessionCalls | null; recordAppView(e: MiniappViewEvent): void },
  rt: Miniapps,
  views: ViewHost,
  opts: { log?: (line: string) => void; limits?: Partial<InlineLimits> } = {},
): InlineViews {
  const calls = apps.sessionAppsHub()
  if (!calls) throw new Error('attachInlineViews: the session manager has no external mini apps (call attachRuntime first)')
  return new InlineViews({ rt, views, calls, emit: (e) => apps.recordAppView(e), ...opts })
}
