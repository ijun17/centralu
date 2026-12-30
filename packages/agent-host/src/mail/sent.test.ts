import { afterEach, describe, expect, it } from 'vitest'
import { PERSON, sessionAddress } from '../kernel/address.js'
import { at, hostWorld } from './host-mail.test-helpers.js'

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) {
    w.stop()
    w.store.close()
  }
})

function world() {
  const w = hostWorld()
  worlds.push(w)
  const heard: [string, string][] = []
  w.sent.hear((sessionId, text) => heard.push([sessionId, text]))
  return { ...w, heard }
}

describe('the mail a session of this host sends (#3093)', () => {
  it('is heard once each, whoever it goes to: the person, a session, a reply and one another computer took', () => {
    const w = world()
    const ask = w.mail.send(at('a'), { to: PERSON, text: 'to the person', needsReply: true, choices: ['One', 'Two'] })
    w.mail.send(at('a'), { to: at('b'), text: 'to a session', needsReply: true })
    w.mail.reply(at('b'), { mailId: w.records.messages.feedOf(at('b'), { limit: 1 })[0]!.id, kind: 'answer', text: 'the answer' })
    w.mail.sentAcross(at('c'), { id: 'hub-bbbbbbbb.m_1', to: sessionAddress('hub-bbbbbbbb', 's9'), text: 'to another computer', needsReply: false })
    w.mail.handled(at('a'), ask.id)
    expect(w.heard).toEqual([['a', 'to the person'], ['a', 'to a session'], ['b', 'the answer'], ['c', 'to another computer']])
  })

  it("is not the person's, Centralu's or a session's of another computer", async () => {
    const w = world()
    w.mail.send(PERSON, { to: at('a'), text: 'from the person', needsReply: false })
    w.mail.notice(at('a'), { body: 'from Centralu', facts: {} })
    await w.across.fromHub({ id: 'hub-bbbbbbbb', name: 'Box' }, { from: sessionAddress('hub-bbbbbbbb', 'a'), name: 'alpha', to: 'b', text: 'from a hub', needsReply: false })
    await w.across.fromMachine({ id: 'm1', name: 'Laptop' }, { sessionId: 's9', name: 'beta', to: PERSON, text: 'from a machine', needsReply: false })
    expect([at('b'), PERSON].flatMap((to) => w.records.messages.feedOf(to, { limit: 5 }).map((m) => m.body))).toEqual(['from a hub', 'from a machine', 'from the person'])
    expect(w.heard).toEqual([])
  })

  it('links a report in the store as it is written there, only for the session that sent it', () => {
    const w = world()
    const plan = '~/Centralu/reports/2026-12-15-100%_plan/index.html'
    w.mail.send(at('a'), { to: PERSON, text: `Pick one: [the plan](${plan}).`, needsReply: false })
    expect(w.sent.linksReport('a', plan)).toBe(true)
    expect(w.sent.linksReport('b', plan)).toBe(false)
    expect(w.sent.linksReport('a', 'reports/2026-12-15-100%_plan/index.html')).toBe(false)
  })
})
