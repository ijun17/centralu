import { afterEach, describe, expect, it } from 'vitest'
import { PERSON } from '../kernel/address.js'
import { hostWorld } from './host-mail.test-helpers.js'

let world: ReturnType<typeof hostWorld>
afterEach(() => world.stop())

const notices = () => world.store.mailbox.messages.feedOf(PERSON, { limit: 50 }).filter((m) => m.dedupeKey?.startsWith('signinlost:'))

describe('a sign-in that stopped working (#2903)', () => {
  it('writes the person one notice for each time it broke, saying what was refused and the tool’s own sign-in step', () => {
    world = hostWorld()
    const codex = { label: 'Codex', step: 'Run codex login in a terminal.' }
    world.hooks.signInLost?.('codex', { ...codex, by: 'usage' }, 1_000)
    world.hooks.signInLost?.('codex', { ...codex, by: 'turn' }, 1_000)
    expect(notices().map((m) => m.body)).toEqual(["Codex's sign-in on this computer stopped working: its usage read was refused. Run codex login in a terminal."])
    expect(world.store.mailbox.messages.recipients(notices()[0]?.id ?? '').map((r) => r.recipient)).toEqual([PERSON])
    world.hooks.signInLost?.('codex', { ...codex, by: 'turn' }, 2_000)
    expect(notices().map((m) => m.body)).toContain("Codex's sign-in on this computer stopped working: a turn was refused. Run codex login in a terminal.")
    expect(notices()).toHaveLength(2)
    expect(world.delivered).toEqual([])
  })
})
