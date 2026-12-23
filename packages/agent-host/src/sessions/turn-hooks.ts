import { hookSession, hookText, isCommand, type HookGiven, type HookPort } from './hooks.js'
import type { SessionCore } from './session-core.js'

export type TurnHooksHost = Pick<SessionCore, 'meta'> & { readonly hook: HookPort }

export class TurnHooks {
  constructor(private readonly host: TurnHooksHost) {}

  private readonly asking = new Map<string, Promise<string>>()

  added(sessionId: string, source: HookGiven['turn.start']['source'], text: string): Promise<string> | null {
    const m = this.host.meta.get(sessionId)
    const answer = m && !isCommand(text) ? this.host.hook('turn.start', hookSession(m), { source, text }) : null
    const before = this.asking.get(sessionId)
    if (!answer && !before) return null
    const turn = Promise.all([answer?.then((a) => hookText(a.parts)) ?? '', before]).then(([added]) => added)
    this.asking.set(sessionId, turn)
    return turn.finally(() => {
      if (this.asking.get(sessionId) === turn) this.asking.delete(sessionId)
    })
  }
}
