import { afterEach, describe, expect, it } from 'vitest'
import { PERSON } from '../kernel/address.js'
import { at, hostWorld } from './host-mail.test-helpers.js'
import { HOUR_MS, hourFloor } from '../kernel/time-constants.js'

/**
 * The warning about a session that keeps compacting and going on (#2024): it is the mailbox's own warning to the person (#2014, D32), written
 * through `MessageService.notice`, once per session per clock hour, and it wakes no one and holds nothing.
 */

let world: ReturnType<typeof hostWorld>
afterEach(() => world.stop())

const warnings = () => world.store.mailbox.messages.feedOf(PERSON, { limit: 50 }).filter((m) => m.facts.compactCycles !== undefined)

describe('compact cycles warning (#2024)', () => {
  it('writes the person one notice naming the session and the count, and one only in a clock hour', () => {
    world = hostWorld()
    world.hooks.compactCycles?.('a', 7)
    world.hooks.compactCycles?.('a', 8)
    const told = warnings()
    expect(told).toHaveLength(1)
    expect(told[0]?.facts.compactCycles).toEqual({ session: at('a'), count: 7 })
    expect(told[0]?.body).toBe('alpha asked to compact its conversation and went on to its next step 7 times in the last hour. It keeps working: look at it if that is more than you expect.')
    expect(told[0]?.dedupeKey).toBe(`compactcycles:${at('a')}:${hourFloor(world.clock.t)}`)
    // For the person only, and no session is woken for it
    expect(world.store.mailbox.messages.recipients(told[0]?.id ?? '').map((r) => r.recipient)).toEqual([PERSON])
    expect(world.delivered).toEqual([])
    // Another session has its own line, and the next hour its own again
    world.hooks.compactCycles?.('b', 9)
    expect(warnings()).toHaveLength(2)
    world.clock.t += HOUR_MS
    world.hooks.compactCycles?.('a', 10)
    expect(warnings()).toHaveLength(3)
  })
})

describe('mail waiting for a session (#2036), the host’s check before it sends `compact_self`’s next step', () => {
  it('counts mail that waits to wake the session, and not once it was delivered', async () => {
    world = hostWorld()
    world.delivery.start()
    expect(world.hooks.waiting?.('b')).toBe(false)
    world.mailbox.send(at('a'), { to: at('b'), text: 'the build is green', needsReply: false })
    expect(world.hooks.waiting?.('b')).toBe(true)
    // Another session’s mailbox is its own
    expect(world.hooks.waiting?.('c')).toBe(false)
    // Delivered: nothing waits any more
    await world.advance(10_000)
    expect(world.delivered.length).toBeGreaterThan(0)
    expect(world.hooks.waiting?.('b')).toBe(false)
  })
})
