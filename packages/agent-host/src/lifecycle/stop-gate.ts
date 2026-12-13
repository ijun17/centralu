import type { HostActivity } from '@cc/protocol'
import type { Drain } from '../drain.js'

export type StopGate = {
  busy(): { busy: HostActivity; calls: number } | null
  refuse(): void
}

export function createStopGate(o: { drain: Drain; activity: () => HostActivity; boundMs?: number }): StopGate {
  return {
    busy() {
      const a = o.activity()
      const calls = Math.max(0, o.drain.running - 1)
      const any = calls > 0 || Object.values(a).some((n) => typeof n === 'number' && n > 0)
      return any ? { busy: a, calls } : null
    },
    refuse() {
      void o.drain.drain(o.boundMs ?? 10_000)
    },
  }
}
