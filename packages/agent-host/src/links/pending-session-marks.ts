import { errorMessage, SessionInfo, stopSeen, type NormalizedEvent, type StopMark } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror, PendingSessionMark, PendingSessionMarkList } from './link-deps.js'

const Stop = SessionInfo.pick({ state: true, interruption: true, lastSeq: true })

type Host = {
  readonly machine: { readonly id: string; readonly name: string }
  readonly list: PendingSessionMarkList
  readonly mirror: HeadersMirror
  heard(event: Extract<NormalizedEvent, { type: 'state_change' | 'interruption' }>): void
  log(line: string): void
}

export class PendingSessionMarks {
  constructor(private readonly host: Host) {}

  private owed(): PendingSessionMark[] {
    return this.host.list.read().filter((d) => d.machine === this.host.machine.id)
  }

  keep(sessionId: string, given: StopMark, clear: boolean): { cleared: boolean; newer: false } {
    const { machine, mirror, list } = this.host
    const all = list.read()
    const before = all.find((d) => d.machine === machine.id && d.sessionId === sessionId)
    const at = given.at ?? before?.at
    const mark = { machine: machine.id, sessionId, seq: Math.max(given.seq, before?.seq ?? 0), ...(at === undefined ? {} : { at }), clear: clear || (before?.clear ?? false) }
    list.write([...all.filter((d) => d !== before), mark])
    const shown = (mirror.read(machine.id, 'sessions') ?? []).find((s) => isObj(s) && s.id === sessionId)
    const cleared = clear && isObj(shown) && shown.state === 'error'
    if (cleared) this.host.heard({ type: 'state_change', sessionId, state: 'idle', reason: 'error_cleared' })
    const stop = Stop.safeParse(shown)
    const interruption = stop.success ? stopSeen(stop.data, mark) : null
    if (interruption) this.host.heard({ type: 'interruption', sessionId, interruption })
    return { cleared, newer: false }
  }

  get unasked(): boolean {
    return this.owed().length > 0
  }

  async apply(call: (method: string, params: unknown) => Promise<unknown>, linkUp: () => boolean): Promise<void> {
    for (const d of this.owed()) {
      try {
        const { machine: _, clear, ...params } = d
        await call(clear ? 'sessions.clearError' : 'sessions.markRead', params)
      } catch (err) {
        if (!linkUp()) return
        this.host.log(`[links] ${this.host.machine.name}: could not give the Done kept while it was away: ${errorMessage(err)}`)
      }
      const given = (x: PendingSessionMark) => x.machine === d.machine && x.sessionId === d.sessionId && x.seq === d.seq && x.at === d.at && x.clear === d.clear
      this.host.list.write(this.host.list.read().filter((x) => !given(x)))
    }
  }

  forget(): void {
    const all = this.host.list.read()
    const left = all.filter((d) => d.machine !== this.host.machine.id)
    if (left.length !== all.length) this.host.list.write(left)
  }
}
