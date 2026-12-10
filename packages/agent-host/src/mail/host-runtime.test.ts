import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { PERSON, sessionAddress } from '../kernel/address.js'
import { mailHost } from './host-runtime.js'
import { FAKE_MAIL_TEXTS } from './mail-texts.test-helpers.js'

/**
 * The host's mailbox as the assembly makes it (`mailHost`), not the tests' rig: every change of a row that crosses a link, the person's
 * own included, tells mail across to compare those rows again
 */

const stores: Store[] = []
afterEach(() => {
  for (const s of stores.splice(0)) s.close()
})

const A = 'a1111111-0000-4000-8000-000000000001'

function host() {
  const store = new Store()
  stores.push(store)
  const info = { id: A, name: 'alpha', projectId: null, kind: 'worker', state: 'idle', pendingQuestions: [], pendingApproval: null }
  const sessions = {
    table: { sessionInfo: (id: string) => (id === A ? info : undefined), listSessions: () => [info], assistantId: () => null },
    record: { labelOf: () => 'alpha' },
    mail: { view: { mailSessions: () => [], onLinkedMachine: () => undefined, hooks: { set: () => {} } } },
    projects: { registry: { projectTrusted: () => false } },
    apps: { appsHub: null },
    remote: { linkedHost: { sharedId: () => null } },
  } as unknown as Parameters<typeof mailHost>[0]['sessions']
  return mailHost({ store, sessions, hostId: 'h1', texts: FAKE_MAIL_TEXTS, push: () => {} })
}

describe("the host's mailbox, as the assembly wires it", () => {
  it('tells mail across when the person reads a mail, so the copy on the other side learns it', () => {
    const m = host()
    const sent = m.mailbox.send(sessionAddress('h1', A), { to: PERSON, text: 'Which branch?', needsReply: true })
    const changed = vi.spyOn(m.across, 'changed')
    m.person.read(sent.id)
    expect(changed).toHaveBeenCalled()
  })
})
