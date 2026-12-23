import type { HostCalls, RelaunchCheck, RelaunchPort } from '../ports/index.js'
import type { UpdatesMock } from './updates.js'
import { deliver } from '../deliver.js'

export class KeeperMock {
  strayProcesses: { pid: number; command: string; cwd: string }[] = []

  backgroundOn = false

  readonly background = {
    get: async () => this.backgroundOn,
    set: async (on: boolean) => {
      this.backgroundOn = on
      return on
    },
  }

  readonly processes: HostCalls['processes'] = {
    strays: async () => [...this.strayProcesses],
    stop: async ({ pids }) => {
      const before = this.strayProcesses.length
      this.strayProcesses = this.strayProcesses.filter((s) => !pids.includes(s.pid))
      return { stopped: before - this.strayProcesses.length }
    },
  }

  relaunchCheck: RelaunchCheck = { ready: false, reason: 'The mock does not relaunch until a test says so' }
  relaunches = 0
  relaunchFails: string | null = null
  private hostBusy: boolean | null = false
  private busyWatchers = new Set<(busy: boolean | null) => void>()

  readonly relaunch: RelaunchPort = {
    check: async () => {
      const c = { ...this.relaunchCheck }
      const installed = this.updatesMock.updateStatus.phase === 'restart_required' ? this.updatesMock.updateStatus.latest : null
      return c.ready && c.version === undefined && installed ? { ...c, version: installed } : c
    },
    relaunch: async () => {
      if (this.relaunchFails) throw new Error(this.relaunchFails)
      this.relaunches++
    },
    watchBusy: (cb) => {
      this.busyWatchers.add(cb)
      cb(this.hostBusy)
      return () => void this.busyWatchers.delete(cb)
    },
  }

  setHostBusy(busy: boolean | null): void {
    this.hostBusy = busy
    deliver(this.busyWatchers, busy)
  }

  constructor(
    private readonly updatesMock: UpdatesMock,
  ) {}
}
