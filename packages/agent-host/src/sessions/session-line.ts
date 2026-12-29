import { isCommand } from '../adapters/session-kit.js'
import { hookSession, hookText, type HookGiven, type HookPort } from './hooks.js'
import type { SessionCore } from './session-core.js'

export type TurnHooksHost = Pick<SessionCore, 'meta'> & { readonly hook: HookPort }

type Asking = { turn: Promise<string>; stop: AbortController }

export class TurnHooks {
  constructor(private readonly host: TurnHooksHost) {}

  private readonly asking = new Map<string, Asking>()

  asks(sessionId: string): boolean {
    return this.asking.has(sessionId)
  }

  stop(sessionId: string): boolean {
    const asking = this.asking.get(sessionId)
    asking?.stop.abort()
    return this.asking.delete(sessionId)
  }

  added(sessionId: string, source: HookGiven['turn.start']['source'], text: string, stopped: () => Error): Promise<string> | null {
    const m = this.host.meta.get(sessionId)
    const answer = m && !isCommand(text) ? this.host.hook('turn.start', hookSession(m), { source, text }) : null
    const before = this.asking.get(sessionId)
    if (!answer && !before) return null
    const stop = before?.stop ?? new AbortController()
    const stopping = new Promise<never>((_resolve, reject) => stop.signal.addEventListener('abort', () => reject(stopped()), { once: true }))
    const turn = Promise.race([stopping, Promise.all([answer?.then((a) => hookText(a.parts)) ?? '', before?.turn]).then(([added]) => added)])
    this.asking.set(sessionId, { turn, stop })
    return turn.finally(() => {
      if (this.asking.get(sessionId)?.turn === turn) this.asking.delete(sessionId)
    })
  }
}
