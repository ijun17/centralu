import { describe, expect, it } from 'vitest'
import { CENTRALU, PERSON } from './address.js'
import { MailPerson } from './person.js'
import { A, world } from './messages.test-helpers.js'

// Design §9 removes the "do not continue" notice to a session whose work the person closed (S9-16)
describe("the person's Mark done of a chain with a delivered task", () => {
  it('withdraws the task and tells the session nothing', () => {
    const w = world()
    const task = w.mail.send(PERSON, { to: A, text: 'tidy the docs', needsReply: true })
    w.records.markDelivered(A, [task.id], Date.now(), null)
    const person = new MailPerson(w.mail, w.records, { delivery: { poke: () => {} }, mailbox: w.mail }, {
      session: () => ({ name: 'alpha', state: 'idle' }),
      projectLabel: (p) => p,
      untrusted: () => false,
      turnOn: () => undefined,
    })
    expect(person.close(task.rootId, 'finished')).toMatchObject({ state: 'done' })
    expect(w.rowOf(task.id, A).settled).toBe('withdrawn')
    expect(w.store.mailbox.feedOf(A, { limit: 10 }).filter((m) => m.sender === CENTRALU)).toEqual([])
  })
})
