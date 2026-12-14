import { afterEach, describe, expect, it } from 'vitest'
import { CENTRALU, sessionAddress } from '../kernel/address.js'
import { at, hostWorld, REMINDER_MS } from './mail.test-helpers.js'
import { MAIL_TEXTS } from '../tools/mail-texts.js'

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
})

const HUB = 'hub-00000009'
const ASKER = sessionAddress(HUB, 'a1a1a1a1-0000-4000-8000-000000000000')

function world() {
  const w = hostWorld({ texts: MAIL_TEXTS })
  worlds.push(w)
  w.afterReady()
  const hub = { name: 'Hub mac', reachable: true, you: 'm1', call: () => Promise.resolve({ ok: true }) }
  w.across.linkUp({ selfName: () => 'Box', hub: (id) => (id === HUB ? hub : undefined), hubs: () => [{ ...hub, id: HUB, label: 'hub-mac' }] })
  return { w, hub }
}

const reminders = (w: ReturnType<typeof world>['w'], id: string) => w.to(id).filter((d) => d.input.line === 'A reminder from Centralu')
const toldAsker = (w: ReturnType<typeof world>['w']) => w.store.mailbox.messages.feedOf(ASKER, { limit: 20 }).filter((m) => m.sender === CENTRALU)

describe("an ask whose asker's computer is away is set aside (#2891)", () => {
  it('gets no reminder and is not marked handled while the asker is away, and its clock starts again when it is back', async () => {
    const { w, hub } = world()
    const m = w.mailbox.send(ASKER, { to: at('b'), text: 'Which branch?', needsReply: true })
    await w.advance(0)
    w.endTurn('b')
    hub.reachable = false
    await w.advance(REMINDER_MS.first + REMINDER_MS.again + REMINDER_MS.last + 5 * 60_000)
    expect(reminders(w, 'b')).toEqual([])
    expect(w.row(m.id, at('b'))?.settled).toBeNull()
    expect(toldAsker(w)).toEqual([])
    hub.reachable = true
    await w.advance(REMINDER_MS.first - 60_000)
    expect(reminders(w, 'b')).toEqual([])
    await w.advance(2 * 60_000)
    expect(reminders(w, 'b')).toHaveLength(1)
  })
})
