import { errorMessage } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror, PendingSessionMark, PendingSessionMarkList } from './link-deps.js'

type Host = {
  readonly machine: { readonly id: string; readonly name: string }
  readonly list: PendingSessionMarkList
  readonly mirror: HeadersMirror
  heard(event: { type: 'state_change'; sessionId: string; state: 'idle'; reason: 'error_cleared' }): void
  log(line: string): void
}

export class PendingSessionMarks {
  constructor(private readonly host: Host) {}

  private owed(): PendingSessionMark[] {
    return this.host.list.read().filter((d) => d.machine === this.host.machine.id)
  }

  keep(sessionId: string, seq: number, clear: boolean): { cleared: boolean; newer: false } {
    const { machine, mirror, list } = this.host
    const all = list.read()
    const before = all.find((d) => d.machine === machine.id && d.sessionId === sessionId)
    const mark = { machine: machine.id, sessionId, seq: Math.max(seq, before?.seq ?? 0), clear: clear || (before?.clear ?? false) }
    list.write([...all.filter((d) => d !== before), mark])
    const shown = (mirror.read(machine.id, 'sessions') ?? []).find((s) => isObj(s) && s.id === sessionId)
    const lastRead = isObj(shown) && typeof shown.lastReadSeq === 'number' ? shown.lastReadSeq : 0
    mirror.patchSession(machine.id, sessionId, { lastReadSeq: Math.max(lastRead, mark.seq) })
    const cleared = clear && isObj(shown) && shown.state === 'error'
    if (cleared) this.host.heard({ type: 'state_change', sessionId, state: 'idle', reason: 'error_cleared' })
    return { cleared, newer: false }
  }

  get unasked(): boolean {
    return this.owed().length > 0
  }

  async apply(call: (method: string, params: unknown) => Promise<unknown>, linkUp: () => boolean): Promise<void> {
    for (const d of this.owed()) {
      try {
        await call(d.clear ? 'sessions.clearError' : 'sessions.markRead', { sessionId: d.sessionId, seq: d.seq })
      } catch (err) {
        if (!linkUp()) return
        this.host.log(`[links] ${this.host.machine.name}: could not give the Done kept while it was away: ${errorMessage(err)}`)
      }
      const given = (x: PendingSessionMark) => x.machine === d.machine && x.sessionId === d.sessionId && x.seq === d.seq && x.clear === d.clear
      this.host.list.write(this.host.list.read().filter((x) => !given(x)))
    }
  }

  forget(): void {
    const all = this.host.list.read()
    const left = all.filter((d) => d.machine !== this.host.machine.id)
    if (left.length !== all.length) this.host.list.write(left)
  }
}
