import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { PERSON } from '../kernel/address.js'

function mailOn(w: CrossWorld) {
  const clock = { t: Date.now() }
  const m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
  m.delivery.start()
  const read = mailReader(w.store)
  return {
    m,
    read,
    told: (giver: string, session: string) => read.to(addressOf(giver)).filter((x) => x.message.facts.card?.session === addressOf(session)),
    deliver: async (sessionId: string) => {
      w.adapters.get('claude')!.handles.get(sessionId)!.acceptsAtOnce = true
      clock.t += 3_000
      await m.delivery.process(addressOf(sessionId))
    },
  }
}

describe('cards in work another session gave (#676)', () => {
  let w: CrossWorld
  let mail: ReturnType<typeof mailOn>
  beforeEach(async () => {
    w = await crossWorld()
    mail = mailOn(w)
  })
  afterEach(async () => {
    mail.m.delivery.stop()
    await w.dispose()
  })

  it('writes the person no notice of a card in their own work: they have the card itself', async () => {
    const target = (await w.mgr.starts.createSession({ projectId: w.target.id, cwd: w.target.path, tool: 'claude', permissionPreset: 'ask' })).id
    const asked = mail.m.mailbox.send(PERSON, { to: addressOf(target), text: 'the script asks', needsReply: true }).id
    void w.mgr.cards.hostCards.askHost(target, { kind: 'other', raw: 'May I?' })
    expect(w.mgr.table.sessionInfo(target)?.pendingApproval).toBeTruthy()
    expect(mail.read.to(addressOf(PERSON))).toEqual([])
    expect(w.store.mailbox.messages.recipient(asked, addressOf(target))).toMatchObject({ settled: null })
  })
})
