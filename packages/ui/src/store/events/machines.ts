import { unheard, type NormalizedEvent } from '@cc/protocol/client'
import { machineAway } from '@cc/core'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { noteMissed } from '../missedRows.js'
import { reloadCommandRuns, resyncOwed } from '../machines.js'
import { askAgain } from '../retry.js'
import { trackWorkingSince } from '../sessionList.js'

const missedOn = (s: AppState, machineId: string) => noteMissed(s, Object.values(s.sessions).filter((x) => x.machine === machineId).map((x) => x.id))

export function machineEvent(e: NormalizedEvent, set: StoreSet, get: StoreGet): boolean {
  if (e.type === 'machine_status') {
    const was = get().machines[e.machine.id]?.status
    const leaves = was === 'connected' && e.machine.status !== 'connected'
    set((s) => ({ machines: { ...s.machines, [e.machine.id]: e.machine }, ...(leaves && missedOn(s, e.machine.id)) }))
    const held = machineAway(e.machine) ? Object.values(get().sessions).filter((x) => x.machine === e.machine.id && unheard(x) !== x) : []
    if (held.length) {
      const sessions = { ...get().sessions, ...Object.fromEntries(held.map((x) => [x.id, unheard(x)])) }
      set((s) => ({ sessions, workingSince: trackWorkingSince(s.workingSince, sessions, Date.now()) }))
    }
    if (was === 'connected' && e.machine.status === 'connected' && resyncOwed(get().platform, e.machine.id)) void get().recoverMachine(e.machine.id)
    if (was !== e.machine.status && get().reports !== null) void get().refreshReports()
    if (was !== 'connected' && e.machine.status === 'connected') {
      get().peekFailedMail()
      askAgain()
    }
    return true
  }
  if (e.type === 'machine_resync') {
    set((s) => ({
      machineResyncs: { ...s.machineResyncs, [e.machineId]: (s.machineResyncs[e.machineId] ?? 0) + 1 },
      ...missedOn(s, e.machineId),
    }))
    reloadCommandRuns(get, e.machineId)
    void get().recoverMachine(e.machineId)
    return true
  }
  return false
}
