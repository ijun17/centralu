import type Database from 'better-sqlite3'
import { Store } from '../dev-services/store.js'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { sessionAddress } from './address.js'
import { Mailbox } from './mailbox.js'
import { MAIL_TEXTS } from '../tools/mail-tool.js'
import { mailReach, type ReachHost } from './reach.js'
import { refusalReason } from './rules.js'
import { SessionRefs } from './session-refs.js'

export const HOST = 'hub-aaaaaaaa'
export const NOW = 1_800_000_000_000
export const addr = (id: string): string => sessionAddress(HOST, id)
/** Two sessions of the trusted project p1, one of the trusted p2, two of the untrusted px, the Assistant, and a child of A */
export const A = addr('a')
export const B = addr('b')
export const C = addr('c')
export const X = addr('x')
export const Y = addr('y')
export const ORC = addr('orc')
export const W = addr('w')

type Sess = { projectId: string | null; askedBy?: string | null; here?: boolean; canReadMail?: boolean; name?: string }

/** A real in-memory store under a message service whose host is a table the test edits */
export function world() {
  const store = new Store()
  const db = (store as unknown as { db: Database.Database }).db
  const sessions = new Map<string, Sess>([
    ['a', { projectId: 'p1', name: 'alpha' }],
    ['b', { projectId: 'p1', name: 'beta' }],
    ['c', { projectId: 'p2', name: 'gamma' }],
    ['x', { projectId: 'px', name: 'xi' }],
    ['y', { projectId: 'px', name: 'upsilon' }],
    ['orc', { projectId: null, name: 'Assistant' }],
    ['w', { projectId: 'p1', askedBy: 'a', name: 'worker' }],
  ])
  const projects = new Map<string, { trusted: boolean; name?: string }>([
    ['p1', { trusted: true, name: 'Pone' }],
    ['p2', { trusted: true }],
    ['px', { trusted: false, name: 'Pex' }],
  ])
  const host: ReachHost = {
    hostId: HOST,
    session: (id) => {
      const s = sessions.get(id)
      return s && { projectId: s.projectId, askedBy: s.askedBy ?? null, here: s.here ?? true, canReadMail: s.canReadMail ?? true, host: 'here', ...(s.name ? { name: s.name } : {}) }
    },
    assistantId: () => 'orc',
    appCalledBy: () => false,
    project: (id) => projects.get(id),
    shown: (a, reader) => refs.shown(a, reader),
  }
  // The hubs that link this host, as a test adds them: the ids a tool prints for their sessions go by their labels
  const hubs: { id: string; label: string; name: string; you: string | null }[] = []
  const refs = new SessionRefs({ hostId: HOST, sessions: () => [], assistantId: () => 'orc', computers: () => ({ machine: () => false, label: () => null, hubs: () => hubs, mirrored: () => [] }) })
  const clock = { t: NOW }
  const reach = mailReach(host)
  const mail = new Mailbox(store.mailbox, reach, { hostId: HOST, texts: MAIL_TEXTS, now: () => clock.t, assistant: () => sessionAddress(HOST, 'orc') })

  const message = (id: string): MailRow => {
    const m = store.mailbox.message(id)
    if (!m) throw new Error(`no message ${id}`)
    return m
  }
  const rowOf = (id: string, recipient: string) => {
    const r = store.mailbox.recipient(id, recipient)
    if (!r) throw new Error(`no row ${id} for ${recipient}`)
    return r
  }
  return { store, db, mail, reach, records: store.mailbox, clock, sessions, projects, message, rowOf, hubs }
}

/** What a refused call said it was refused for; 'NOT REFUSED' when it was not */
export function refusedFor(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    return refusalReason(e) ?? `not a refusal: ${String(e)}`
  }
  return 'NOT REFUSED'
}

/** `refusedFor` of a call that answers later */
export async function refusedForAsync(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
  } catch (e) {
    return refusalReason(e) ?? `not a refusal: ${String(e)}`
  }
  return 'NOT REFUSED'
}
