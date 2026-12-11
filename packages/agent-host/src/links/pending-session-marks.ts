import { errorMessage } from '@cc/protocol'
import { isObj } from '../kernel/json-value.js'
import type { HeadersMirror, PendingSessionMark, PendingSessionMarkList } from './link-deps.js'

/**
 * Done on a row of a linked machine that is away (#2815). Done is the person's own record of having looked, so it does not
 * wait on the machine: the hub keeps the mark, shows it in the headers mirror every list of an away machine is read from,
 * and gives it to the machine at its next hello, before its lists are read (as the deletes owed, pending-project-deletes.ts).
 * A read mark only rises (`SessionSettings.markRead` takes the larger), so giving one twice changes nothing; an error is
 * cleared there only if no newer one came (`clearError`), which the machine's lists then say.
 */

/** What the role reads of its machine */
type Host = {
  readonly machine: { readonly id: string; readonly name: string }
  readonly list: PendingSessionMarkList
  readonly mirror: HeadersMirror
  /** An event as the machine itself would have said it: the mirror follows and the hub's windows are told */
  heard(event: { type: 'state_change'; sessionId: string; state: 'idle'; reason: 'error_cleared' }): void
  log(line: string): void
}

export class PendingSessionMarks {
  constructor(private readonly host: Host) {}

  private owed(): PendingSessionMark[] {
    return this.host.list.read().filter((d) => d.machine === this.host.machine.id)
  }

  /**
   * Keeps Done on `sessionId` (the machine's own id) up to `seq`, `clear` for a row that showed an error, and shows it at
   * once. Answers what `sessions.clearError` would have: the error the mirror shows is cleared, nothing newer is known
   */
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

  /**
   * Whether a mark is owed: every one given is let go, so one left was kept after the hello took its list (a Done while the
   * machine's lists were read), or the link went. The hello asks again while the link holds (`readLists`)
   */
  get unasked(): boolean {
    return this.owed().length > 0
  }

  /** Gives the machine every mark owed, at its hello. `linkUp` says whether a failed call failed because the link went */
  async apply(call: (method: string, params: unknown) => Promise<unknown>, linkUp: () => boolean): Promise<void> {
    for (const d of this.owed()) {
      try {
        await call(d.clear ? 'sessions.clearError' : 'sessions.markRead', { sessionId: d.sessionId, seq: d.seq })
      } catch (err) {
        if (!linkUp()) return
        // A session gone there, or a build that refuses it: its own lists say what it holds, and the mark is let go
        this.host.log(`[links] ${this.host.machine.name}: could not give the Done kept while it was away: ${errorMessage(err)}`)
      }
      // Only the mark as given: one kept meanwhile with a higher seq or a clear is owed still
      const given = (x: PendingSessionMark) => x.machine === d.machine && x.sessionId === d.sessionId && x.seq === d.seq && x.clear === d.clear
      this.host.list.write(this.host.list.read().filter((x) => !given(x)))
    }
  }

  /** The machine was removed from the hub: nothing is owed to it */
  forget(): void {
    const all = this.host.list.read()
    const left = all.filter((d) => d.machine !== this.host.machine.id)
    if (left.length !== all.length) this.host.list.write(left)
  }
}
