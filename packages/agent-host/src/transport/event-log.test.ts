import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { heapMB, MB } from '../heap.test-helpers.js'
import { EventLog, type LoggedEvent } from './event-log.js'

const ev = (text: string): NormalizedEvent => ({ type: 'message_delta', sessionId: 's1', role: 'assistant', text })

const eventOf = (e: LoggedEvent): NormalizedEvent => (JSON.parse(e.frame) as { event: NormalizedEvent }).event

describe('EventLog: reconnect restoration', () => {
  it('assigns seq as a monotonic increase starting from 1', () => {
    const log = new EventLog()
    expect(log.append(ev('a')).seq).toBe(1)
    expect(log.append(ev('b')).seq).toBe(2)
    expect(log.currentSeq).toBe(2)
  })

  it('an event that cannot be kept takes no number, so the next one leaves no gap', () => {
    const log = new EventLog()
    log.append(ev('a'))
    expect(() => log.append({ ...ev('b'), text: 1n } as never)).toThrow()
    expect(log.append(ev('c')).seq).toBe(2)
  })

  it('connect → N events → disconnect → reconnect at afterSeq → receives only what was missed', () => {
    const log = new EventLog()
    log.append(ev('1'))
    log.append(ev('2'))
    log.append(ev('3'))
    log.append(ev('4'))

    const { events, resyncRequired } = log.since(2, log.streamEpoch)
    expect(resyncRequired).toBe(false)
    expect(events.map((e) => e.seq)).toEqual([3, 4])
    expect(eventOf(events[0]!)).toEqual(ev('3'))
  })

  it('an empty array when already caught up to the latest', () => {
    const log = new EventLog()
    log.append(ev('1'))
    expect(log.since(1, log.streamEpoch)).toEqual({ events: [], resyncRequired: false })
  })

  it('afterSeq 0 gives the whole buffer (first connection)', () => {
    const log = new EventLog()
    log.append(ev('1'))
    log.append(ev('2'))
    expect(log.since(0).events.map((e) => e.seq)).toEqual([1, 2])
  })

  it('a request past the edge of the buffer gets resyncRequired', () => {
    const log = new EventLog(3)
    for (let i = 0; i < 10; i++) log.append(ev(String(i)))
    expect(log.oldestSeq).toBe(8)
    const r = log.since(2, log.streamEpoch)
    expect(r.resyncRequired).toBe(true)
    expect(r.events).toEqual([])
  })

  it('signals loss even when it reconnects like a first connection after a long disconnect', () => {
    const log = new EventLog(2)
    for (let i = 0; i < 5; i++) log.append(ev(String(i)))
    expect(log.since(0).resyncRequired).toBe(true)
  })

  it('requires a resync when a number it never assigned shows up (the host came back up)', () => {
    const log = new EventLog()
    for (let i = 0; i < 3; i++) log.append(ev(String(i)))
    expect(log.since(5000, log.streamEpoch)).toEqual({ events: [], resyncRequired: true })
    expect(log.since(3, log.streamEpoch)).toEqual({ events: [], resyncRequired: false })
  })

  it('discards the oldest first once capacity is exceeded', () => {
    const log = new EventLog(3)
    for (let i = 0; i < 5; i++) log.append(ev(String(i)))
    expect(log.since(4, log.streamEpoch).events.map((e) => e.seq)).toEqual([5])
  })

  it('a cursor from another host lifetime gets a resync, never that lifetime\'s events', () => {
    const before = new EventLog()
    for (let i = 0; i < 3; i++) before.append(ev(`A${i + 1}`))
    const after = new EventLog()
    for (let i = 0; i < 5; i++) after.append(ev(`B${i + 1}`))
    expect(after.streamEpoch).not.toBe(before.streamEpoch)
    expect(after.since(3, before.streamEpoch)).toEqual({ events: [], resyncRequired: true })
    expect(after.since(0, before.streamEpoch)).toEqual({ events: [], resyncRequired: true })
    expect(after.since(3, after.streamEpoch).events.map((e) => e.seq)).toEqual([4, 5])
  })

  it('a positive cursor without any epoch gets a resync, even when that seq exists here', () => {
    const log = new EventLog()
    for (let i = 0; i < 3; i++) log.append(ev(String(i)))
    expect(log.since(1)).toEqual({ events: [], resyncRequired: true })
    expect(log.since(0).events.map((e) => e.seq)).toEqual([1, 2, 3])
  })

  it('a cursor of 0 with this lifetime\'s epoch replays from the first event', () => {
    const log = new EventLog()
    log.append(ev('1'))
    log.append(ev('2'))
    expect(log.since(0, log.streamEpoch).events.map((e) => e.seq)).toEqual([1, 2])
  })
})

describe('EventLog: memory is bounded by size, not only by count (#392)', () => {
  const image = (n: number): NormalizedEvent =>
    ({ type: 'message_image', sessionId: 's1', mime: 'image/png', data: 'x'.repeat(n) }) as never

  it('drops the oldest events once the serialised total passes the cap', () => {
    const log = new EventLog(2000, 10_000)
    for (let i = 0; i < 50; i++) log.append(image(1_000))
    expect(log.currentSeq).toBe(50)
    expect(log.oldestSeq).toBeGreaterThan(40)
    expect(log.since(1, log.streamEpoch).resyncRequired).toBe(true)
    expect(log.since(49, log.streamEpoch).events.map((e) => e.seq)).toEqual([50])
  })

  it('keeps the newest event even when it alone is past the cap', () => {
    const log = new EventLog(2000, 10_000)
    log.append(image(1_000))
    log.append(image(50_000))
    expect(log.oldestSeq).toBe(2)
    expect(log.since(1, log.streamEpoch).events.map((e) => e.seq)).toEqual([2])
  })

  it('counts both texts of an event that newer windows know by another name (#3164)', () => {
    const view = { type: 'miniapp_view', sessionId: 's1', callId: 'c', toolResult: 'x'.repeat(1_000) } as never
    const log = new EventLog(2000, 10_000)
    for (let i = 0; i < 20; i++) log.append(view)
    const kept = log.since(log.oldestSeq, log.streamEpoch).events
    expect(kept.length).toBeGreaterThan(1)
    expect(new Set(kept.flatMap((e) => [e.frame, e.miniappNamed])).size).toBe(kept.length * 2)
    expect(kept.length * 2_000).toBeLessThan(10_000)
  })

  it('still drops by count when the events are small', () => {
    const log = new EventLog(3)
    for (let i = 0; i < 5; i++) log.append(ev(String(i)))
    expect(log.oldestSeq).toBe(3)
  })
})

describe('EventLog: what an event was cut from', () => {
  const OUTPUTS = 40
  const parsedOutput = (): string => JSON.parse(`"${'x'.repeat(MB)}"`) as string

  it.each<[string, (output: string) => NormalizedEvent]>([
    ['a result’s summary', (output) => ({ type: 'tool_result', sessionId: 's1', callId: 'c', ok: true, summary: output.slice(0, 2000) })],
    ['the new end of a running output', (output) => ({ type: 'tool_output_delta', sessionId: 's1', callId: 'c', text: output.slice(-100) })],
    ['a call’s title', (output) => ({ type: 'tool_call', sessionId: 's1', callId: 'c', summary: { tool: 'Bash', title: output.slice(0, 200), paths: [] } })],
  ])('keeps %s, not the whole output with it', (_what, cut) => {
    const log = new EventLog()
    const before = heapMB()
    for (let i = 0; i < OUTPUTS; i++) log.append(cut(parsedOutput()))
    expect(heapMB() - before).toBeLessThan(OUTPUTS / 4)
    expect(log.since(0, log.streamEpoch).events.map(eventOf)).toEqual(Array.from({ length: OUTPUTS }, () => cut('x'.repeat(MB))))
  })
})
