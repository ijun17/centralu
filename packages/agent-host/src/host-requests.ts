import { randomUUID } from 'node:crypto'
import type { HostRequest, HostRequestOutcome, NormalizedEvent } from '@cc/protocol'
import type { SessionArchive } from './sessions/archive/index.js'
import type { HostAskAnswer } from './sessions/cards/index.js'
import type { WindowRpc } from './sessions/window-rpc.js'
import { cardWithdrawn, plainQuoted } from './kernel/tool-answers.js'
import { rpcError } from './kernel/rpc-error.js'
import { asObj, str } from './kernel/json-value.js'
import { asItRuns, effectOf, namedTargets } from './host-request-targets.js'
import { isDevTabOrigin, type DevTabs } from './transport/dev-tabs.js'
import type { RequestFrom } from './transport/server.js'

export const HOST_REQUEST_LIMITS = { maxOpen: 8, lifetimeMs: 15 * 60_000, windowGoneMs: 30_000 }

const SHOWN_PARAMS_MAX = 2000

const QUOTED_NAME_MAX = 200

export function quotedName(value: string): string {
  for (let max = 60; ; max = Math.floor(max / 2)) {
    const quoted = plainQuoted(value, max)
    if (quoted.length <= QUOTED_NAME_MAX || max === 0) return quoted
  }
}

export type HostRequestsDeps = {
  emit: (event: NormalizedEvent) => void
  rpc: WindowRpc
  trashFlow: SessionArchive['asking']
  canShow: () => boolean
  sessionName?: (sessionId: string) => string | null
  devTabs?: DevTabs
  now?: () => number
  limits?: Partial<typeof HOST_REQUEST_LIMITS>
}

type Waiting = { request: HostRequest; settle: (answer: 'allow' | 'deny' | null, outcome: HostRequestOutcome) => void }

type Ended = { decision: 'allow' | 'deny' | null; outcome: HostRequestOutcome | 'too_many_requests' | 'no_window' }

type RequestRefusal = 'no_window' | 'too_many_requests' | 'denied' | 'withdrawn' | 'expired' | 'not_done'

export class HostRequests {
  private readonly open = new Map<string, Waiting>()
  private readonly limits: typeof HOST_REQUEST_LIMITS
  private readonly now: () => number
  private noWindow: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly deps: HostRequestsDeps) {
    this.limits = { ...HOST_REQUEST_LIMITS, ...deps.limits }
    this.now = deps.now ?? Date.now
  }

  async ask(method: string, params: unknown, from: RequestFrom, signal: AbortSignal): Promise<unknown> {
    const early = this.cannotRaise()
    if (early) throw unanswered(method, early)
    const p = asObj(params)
    switch (method) {
      case 'host.trustDevTab':
        return this.trustDevTab(params, from, signal)
      case 'trash.purge':
        return this.viaTrash(method, from, signal, { action: 'delete', sessionId: str(p.sessionId), what: 'session' }, () => ({ ok: true }))
      case 'trash.purgeSubagentSteps':
        return this.viaTrash(method, from, signal, { action: 'delete', sessionId: str(p.sessionId), what: 'steps' }, () => ({ ok: true }))
      case 'trash.empty':
        return this.viaTrash(method, from, signal, { action: 'empty' }, (purged, text, failed) => ({ purged, failed, text }))
      default:
        return this.generic(method, params, from, signal)
    }
  }

  private async trustDevTab(params: unknown, from: RequestFrom, signal: AbortSignal): Promise<{ ok: true; key: string; expiresAt: number }> {
    const notDone = (why: string) => refused('not_done', `host.trustDevTab was not done: ${why}.`)
    const devTabs = this.deps.devTabs
    if (!devTabs) throw notDone('only a desktop host trusts a dev browser tab, not a centralu serve host')
    if (from.session !== undefined || from.socket === undefined) throw notDone('only a dev browser tab holding the limited credential asks to be trusted')
    if (!isDevTabOrigin(from.origin)) throw notDone('it did not come from a local dev browser origin (127.0.0.1 or localhost on port 5173 or 5174)')
    const runs = asItRuns('host.trustDevTab', params)
    if (!runs.ok) throw notDone(runs.why)
    const code = str(asObj(runs.params).code)
    if (!devTabs.takeCode(from.socket, code)) throw notDone('the code is not the one this host gave this tab; ask again from the tab')
    const question =
      `Let the dev browser tab at ${plainQuoted(from.origin, 120)} send messages as you? It shows the code ${code}. ` +
      'Its messages, also to linked computers, then read as typed by you rather than by a script, until the tab is closed, for at most 24 hours. ' +
      'It keeps the rights of a program on this computer: approvals, deletions, mail and settings stay with this window. ' +
      'Allow only if you clicked "Trust this tab" and the tab shows the same code. Settings → Permissions takes it back.'
    const answer = await this.card('host.trustDevTab', question, from, signal)
    if (answer.decision !== 'allow') throw unanswered('host.trustDevTab', answer.outcome)
    const { key, expiresAt } = devTabs.grant(from.origin, from.socket)
    return { ok: true, key, expiresAt }
  }

  private async generic(method: string, params: unknown, from: RequestFrom, signal: AbortSignal): Promise<unknown> {
    const runs = asItRuns(method, params)
    if (!runs.ok) throw refused('not_done', `${method} was not done: ${runs.why}.`)
    const shown = JSON.stringify(runs.params ?? {})
    if (shown.length > SHOWN_PARAMS_MAX) {
      throw refused('not_done', `The parameters of ${method} are too long to show the person whole (${shown.length} characters, at most ${SHOWN_PARAMS_MAX}), so it was not done.`)
    }
    const targets = await namedTargets(this.deps.rpc, runs.params)
    if (!targets.ok) throw refused('not_done', `${method} was not done: ${targets.why}.`)
    const question =
      `Allow ${method}${targets.text ? ` for ${targets.text}` : ''}? ${effectOf(method, runs.params)}` +
      `A program on this computer called it with ${plainQuoted(shown, SHOWN_PARAMS_MAX)}. ` +
      'It cannot be undone or widens what runs without asking, so it waits for you. Allow it only if you asked for this.'
    const answer = await this.card(method, question, from, signal)
    if (answer.decision !== 'allow') throw unanswered(method, answer.outcome)
    const now = await namedTargets(this.deps.rpc, runs.params)
    if (!now.ok || now.text !== targets.text) {
      throw refused('not_done', `${method} was not done: what its card named changed while it stood (${now.ok ? `now ${now.text}` : now.why}).`)
    }
    const trusted = from.socket !== undefined && this.deps.devTabs?.trusts(from.socket) === true
    return this.deps.rpc(method, runs.params, { client: -1, rights: 'limited', label: from.client, ...(trusted ? { trustedDev: true as const } : {}) })
  }

  list(): HostRequest[] {
    return [...this.open.values()].map((w) => w.request).sort((a, b) => a.createdAt - b.createdAt)
  }

  answer(requestId: string, decision: 'allow' | 'deny'): boolean {
    const w = this.open.get(requestId)
    if (!w) return false
    w.settle(decision, decision === 'allow' ? 'allowed' : 'denied')
    return true
  }

  closeAll(): void {
    for (const w of [...this.open.values()]) w.settle(null, 'withdrawn')
  }

  showingChanged(count: number): void {
    if (count > 0) {
      if (this.noWindow) clearTimeout(this.noWindow)
      this.noWindow = null
      return
    }
    if (this.noWindow || this.open.size === 0) return
    this.noWindow = setTimeout(() => {
      this.noWindow = null
      if (!this.deps.canShow()) this.closeAll()
    }, this.limits.windowGoneMs)
    this.noWindow.unref?.()
  }

  private cannotRaise(): 'too_many_requests' | 'no_window' | null {
    if (this.open.size >= this.limits.maxOpen) return 'too_many_requests'
    if (!this.deps.canShow()) return 'no_window'
    return null
  }

  private async viaTrash(
    method: string,
    from: RequestFrom,
    signal: AbortSignal,
    req: { action: 'delete'; sessionId: string; what: 'session' | 'steps' } | { action: 'empty' },
    result: (purged: number, text: string, failed: { sessionId: string; name: string; error: string }[]) => unknown,
  ): Promise<unknown> {
    const asked: Ended[] = []
    let purged = 0
    const failed: { sessionId: string; name: string; error: string }[] = []
    const names = new Map<string, string>()
    const asker = async (_caller: string, detail: { raw: string }, cardSignal?: AbortSignal): Promise<HostAskAnswer> => {
      const answer = await this.card(method, detail.raw, from, cardSignal ?? signal)
      asked.push(answer)
      return answer.decision
    }
    const flow = this.deps.trashFlow(asker, async (m, p) => {
      try {
        const r = await this.deps.rpc(m, p)
        if (m === 'trash.list') for (const row of listed(r)) names.set(row.id, row.name)
        if (m === 'trash.purge') purged++
        return r
      } catch (e) {
        if (m === 'trash.purge') {
          const sessionId = str(asObj(p).sessionId)
          failed.push({ sessionId, name: names.get(sessionId) ?? sessionId, error: e instanceof Error ? e.message : String(e) })
        }
        throw e
      }
    })
    const answer = await (req.action === 'delete' ? flow.deleteArchived('', req.sessionId, req.what, signal) : flow.emptyArchive('', signal))
    if (!answer.ok) {
      const ended = asked.at(-1)
      if (ended && (ended.outcome === 'too_many_requests' || ended.outcome === 'no_window')) throw unanswered(method, ended.outcome)
      throw rpcError(answer.error, 'internal', { data: { refused: ended && ended.decision !== 'allow' ? refusalOf(ended.outcome) : 'not_done' } })
    }
    return result(purged, answer.text, failed)
  }

  private card(method: string, question: string, from: RequestFrom, signal: AbortSignal): Promise<Ended> {
    if (signal.aborted) return Promise.resolve({ decision: null, outcome: 'withdrawn' })
    const cannot = this.cannotRaise()
    if (cannot) return Promise.resolve({ decision: null, outcome: cannot })
    const createdAt = this.now()
    const request: HostRequest = {
      requestId: randomUUID(),
      method,
      question,
      client: from.client === null ? null : quotedName(from.client),
      session: from.session ? quotedName(this.deps.sessionName?.(from.session) ?? from.session) : null,
      createdAt,
      expiresAt: createdAt + this.limits.lifetimeMs,
    }
    return new Promise((resolve) => {
      const onAbort = () => settle(null, 'withdrawn')
      const timer = setTimeout(() => settle(null, 'expired'), this.limits.lifetimeMs)
      timer.unref?.()
      const settle = (decision: 'allow' | 'deny' | null, outcome: HostRequestOutcome) => {
        if (!this.open.delete(request.requestId)) return
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        this.deps.emit({ type: 'host_request_resolved', requestId: request.requestId, outcome })
        resolve({ decision, outcome })
      }
      this.open.set(request.requestId, { request, settle })
      signal.addEventListener('abort', onAbort, { once: true })
      this.deps.emit({ type: 'host_request', request })
    })
  }
}

function refusalOf(outcome: Ended['outcome']): RequestRefusal {
  if (outcome === 'too_many_requests' || outcome === 'no_window') return outcome
  return outcome === 'denied' ? 'denied' : outcome === 'expired' ? 'expired' : 'withdrawn'
}

function listed(r: unknown): { id: string; name: string }[] {
  const sessions = asObj(r).sessions
  if (!Array.isArray(sessions)) return []
  return sessions.flatMap((row: unknown) => {
    const f = asObj(row)
    return typeof f.id === 'string' && typeof f.name === 'string' ? [{ id: f.id, name: f.name }] : []
  })
}

function refused(why: RequestRefusal, message: string): Error {
  return rpcError(message, 'internal', { data: { refused: why } })
}

function unanswered(method: string, outcome: Ended['outcome']): Error {
  const why = refusalOf(outcome)
  switch (why) {
    case 'too_many_requests':
      return refused(why, `Too many requests already wait for the person in the Centralu window, so ${method} was not done.`)
    case 'no_window':
      return refused(why, `No Centralu window is open to ask the person, so ${method} was not done. It needs the person's approval in the window.`)
    case 'denied':
      return refused(why, `The person did not allow ${method}, so it was not done.`)
    case 'expired':
      return refused(why, `Nobody answered the card for ${method} in time, so it was not done.`)
    default:
      return refused(why, cardWithdrawn('it was not done', `The card for ${method}`))
  }
}
