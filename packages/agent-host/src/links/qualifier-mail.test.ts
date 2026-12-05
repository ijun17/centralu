import { describe, expect, it } from 'vitest'
import { Qualifier } from './qualifier.js'

/**
 * A linked machine's mail in the hub's terms (#2268): the hub lists the machine's Tasks and opens its mail, so every party they name reads as the
 * hub's mail names it (docs/plans/linked-mail.md §6), and the machine's mail news reaches the hub's windows without being news for the person.
 */

const HUB = 'hub-aaaa1111'
/** The machine's own id in mail addresses (its answer to the hub's offer) */
const OWN = 'hub-bbbb2222'
const ROOT = `${OWN}.m_01JABCDEFGHJKMNPQRSTVWXY01`

const party = (address: string, extra: Record<string, unknown> = {}) => ({ address, kind: 'session', sessionId: null, name: null, state: null, ...extra })

function machine(own: string | null = OWN) {
  const q = new Qualifier('m1', 1)
  q.mail = { hub: HUB, own, computer: () => 'Box' }
  return q
}

describe("a linked machine's mail parties in the hub's terms", () => {
  it("names the machine's own session as the hub does, `<name> on <machine>`", () => {
    expect(machine().mailParty(party(`session:${OWN}/w1`, { sessionId: 'w1', name: 'Docs', state: 'idle' }))).toEqual(
      party(`session:${HUB}/m1.w1`, { sessionId: 'm1.w1', name: 'Docs on Box', state: 'idle' }),
    )
  })

  it("reads the hub's person, which the machine names as an address of the hub, as the person", () => {
    expect(machine().mailParty(party(`session:${HUB}/person`, { sessionId: 'person' }))).toEqual({ address: 'person', kind: 'person', sessionId: null, name: null, state: null })
  })

  it("keeps what is on the hub's side already, the person, Centralu, and any other host's", () => {
    const q = machine()
    for (const p of [
      party(`session:${HUB}/h1`, { sessionId: 'h1', name: 'Lead' }),
      party(`session:${HUB}/m2.x`, { sessionId: 'm2.x' }),
      // A session of a machine the machine links itself as a hub, and one of another hub that links it: not the hub's to rename
      party(`session:${OWN}/m3.y`, { sessionId: 'm3.y' }),
      party('session:hub-cccc3333/z', { sessionId: 'z' }),
      { address: 'person', kind: 'person', sessionId: null, name: null, state: null },
      { address: 'centralu', kind: 'centralu', sessionId: null, name: null, state: null },
    ]) {
      expect(q.mailParty(p)).toEqual(p)
    }
  })

  it("qualifies the project of the machine's own app", () => {
    expect(machine().mailParty({ address: `app:${OWN}/p1/notes`, kind: 'app', sessionId: null, name: 'notes', state: null })).toEqual({
      address: `app:${HUB}/m1.p1/notes`,
      kind: 'app',
      sessionId: null,
      name: 'notes',
      state: null,
    })
    expect(machine().mailParty({ address: 'app:hub-cccc3333/p1/notes', kind: 'app' })).toEqual({ address: 'app:hub-cccc3333/p1/notes', kind: 'app' })
  })

  it("leaves the machine's own sessions as they are when its answer did not say its id (a build from before it), and everything before the offer is answered", () => {
    const own = party(`session:${OWN}/w1`, { sessionId: 'w1', name: 'Docs' })
    expect(machine(null).mailParty(own)).toEqual(own)
    expect(machine(null).mailParty(party(`session:${HUB}/person`))).toMatchObject({ address: 'person', kind: 'person' })
    expect(new Qualifier('m1', 1).mailParty(own)).toEqual(own)
  })

  it('qualifies a Tasks row’s id so it opens on the machine', () => {
    expect(machine().taskRow({ id: ROOT, owner: party(`session:${OWN}/w1`, { sessionId: 'w1' }), assignee: party('person', { kind: 'person' }), state: 'open' })).toEqual({
      id: `m1.${ROOT}`,
      owner: party(`session:${HUB}/m1.w1`, { sessionId: 'm1.w1' }),
      assignee: party('person', { kind: 'person' }),
      state: 'open',
    })
  })

  it("leaves out the items of the machine's own Inbox: what its own person gave or has, and what an earlier build held there for them", () => {
    const w1 = party(`session:${OWN}/w1`, { sessionId: 'w1' })
    const me = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
    const t = (owner: unknown, assignee: unknown, state = 'open') => ({ id: ROOT, owner, assignee, state })
    const rows = machine().taskRows([t(me, w1), t(w1, me), t(w1, party(`session:${OWN}/w2`), 'held'), t(w1, party(`session:${HUB}/person`)), 3])
    // What it cannot read passes as it is, for the window's parse
    expect(rows).toEqual([{ ...t(party(`session:${HUB}/m1.w1`, { sessionId: 'm1.w1' }), me), id: `m1.${ROOT}` }, 3])
  })

  it('names every party of an opened mail in the hub’s terms', () => {
    const w1 = party(`session:${OWN}/w1`, { sessionId: 'w1', name: 'Docs' })
    const hubW1 = party(`session:${HUB}/m1.w1`, { sessionId: 'm1.w1', name: 'Docs on Box' })
    const me = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
    const item = (sender: unknown, to: unknown) => ({ id: ROOT, sender, to, body: 'x' })
    expect(machine().mailOpened({ mail: item(w1, me), answers: null, replies: [item(me, w1)] })).toEqual({ mail: item(hubW1, me), answers: null, replies: [item(me, hubW1)] })
  })
})

describe("a linked machine's mail news", () => {
  it('reaches the hub’s windows, never as something for the person to be told of', () => {
    const from = party(`session:${OWN}/w1`, { sessionId: 'w1' })
    expect(machine().event({ type: 'mail_changed', toPerson: true, arrived: { messageId: ROOT, from, needsReply: false, preview: 'hi' } })).toEqual({ type: 'mail_changed', toPerson: false })
  })

  // #2333: a session there opens its mail line's mails through the hub, which routes `mail.read` by the mail's machine
  it("names the mails of a mail line in a session there as the machine's, live and stored alike", () => {
    const mail = [{ messageId: ROOT }]
    const line = { type: 'notice', sessionId: 'w1', level: 'info', from: 'Centralu', label: 'mail', text: '1 message from c1', mail }
    const qualified = [{ messageId: `m1.${ROOT}` }]
    expect(machine().event(line)).toMatchObject({ sessionId: 'm1.w1', mail: qualified })
    expect(machine().messages([{ sessionId: 'w1', seq: 3, role: 'system', kind: 'marker', ts: 1, payload: line }])).toEqual([
      expect.objectContaining({ sessionId: 'm1.w1', payload: expect.objectContaining({ sessionId: 'm1.w1', mail: qualified }) }),
    ])
    // A notice with no mail, and a stored row of another kind, gain no field
    expect(machine().event({ type: 'notice', sessionId: 'w1', level: 'info', text: 'x' })).not.toHaveProperty('mail')
  })
})
