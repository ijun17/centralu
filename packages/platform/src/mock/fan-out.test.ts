import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { MockPlatform } from './index.js'

describe('the mock fan-out', () => {
  let quiet: MockInstance<typeof console.error>
  beforeEach(() => {
    quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => quiet.mockRestore())
  const boom = () => {
    throw new Error('subscriber broke')
  }

  it('an event and a connection change still reach the subscriber after one that throws', () => {
    const m = new MockPlatform()
    const events: NormalizedEvent[] = []
    const states: string[] = []
    m.events.subscribe(boom)
    m.events.subscribe((e) => events.push(e))
    m.events.onConnectionChange(boom)
    m.events.onConnectionChange((s) => states.push(s))
    m.emit({ type: 'projects_changed' })
    m.setConnectionState('disconnected')
    expect(events).toHaveLength(1)
    expect(states).toEqual(['disconnected'])
    expect(quiet).toHaveBeenCalledTimes(2)
  })

  it('the keeper’s activity report and terminal output do too', () => {
    const m = new MockPlatform()
    const busy: (boolean | null)[] = []
    const out: string[] = []
    m.relaunch.watchBusy((b) => {
      if (b) boom()
    })
    m.relaunch.watchBusy((b) => busy.push(b))
    m.events.onTerminalOutput(boom)
    m.events.onTerminalOutput((e) => out.push(e.data))
    m.setHostBusy(true)
    m.emitTerminal('t1', 'hi')
    expect(busy).toEqual([false, true])
    expect(out).toEqual(['hi'])
  })
})
