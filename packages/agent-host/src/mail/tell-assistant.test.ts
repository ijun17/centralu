import { afterEach, describe, expect, it } from 'vitest'
import { at, hostWorld } from './host-mail.test-helpers.js'

const DAY_MS = 24 * 60 * 60 * 1000

let world: ReturnType<typeof hostWorld>
afterEach(() => world.stop())

describe('what Centralu hands to the Assistant (#2985)', () => {
  it('wakes it once for each key, not again days later', async () => {
    world = hostWorld()
    world.delivery.start()
    const tell = async (text: string, key: string) => {
      world.hooks.tellAssistant?.(text, key)
      await world.advance(10_000)
    }
    await tell('Newest: 1.19.6.', 'cli-update:opencode:1.19.2')
    await tell('Newest: 1.19.7.', 'cli-update:opencode:1.19.2')
    world.clock.t += 7 * DAY_MS
    await world.advance(60_000)
    await tell('Newest: 1.19.8.', 'cli-update:opencode:1.19.2')
    const bodies = () => world.store.mailbox.messages.feedOf(at('orc'), { limit: 50 }).map((m) => m.body)
    expect(bodies()).toEqual(['[Centralu] Notice: Newest: 1.19.6.'])
    expect(world.delivered.map((d) => d.sessionId)).toEqual(['orc'])
    await tell('Newest: 1.19.9.', 'cli-update:opencode:1.19.7')
    expect(bodies()).toHaveLength(2)
    expect(world.to('orc')).toHaveLength(2)
  })
})
