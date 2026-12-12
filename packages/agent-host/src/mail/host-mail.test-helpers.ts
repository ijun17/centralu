import type { SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { FAKE_MAIL_TEXTS } from './mail-texts.test-helpers.js'
import type { MailTexts } from './mail-texts.js'
import { sessionAddress } from '../kernel/address.js'
import { deliveryCore } from './delivery.test-helpers.js'
import { hostMail, type HostMailSessions } from './host-mail.js'
import { mailToolOver } from './mail-tool.test-helpers.js'
import type { PersonLine } from './frame.js'

export const HOST = 'hub-aaaaaaaa'
export const NOW = 1_800_000_000_000
export const at = (id: string): string => sessionAddress(HOST, id)

export type Sess = { name: string; projectId: string | null; askedBy?: string; kind?: 'worker' | 'assistant' }
const SESSIONS: Record<string, Sess> = {
  a: { name: 'alpha', projectId: 'p1' },
  b: { name: 'beta', projectId: 'p1' },
  c: { name: 'gamma', projectId: 'p2' },
  x: { name: 'xi', projectId: 'px' },
  orc: { name: 'Assistant', projectId: null, kind: 'assistant' },
  w: { name: 'worker', projectId: 'p1', askedBy: 'a' },
  o: { name: 'orchestrated', projectId: 'p1', askedBy: 'orc' },
}

/**
 * The host's mail as `main.ts` wires it (`hostMail`), over a real store and a table of sessions the test edits, with a clock and a scheduler that move
 * only when the test moves them. Pass the store of an earlier world to start "the next host" on it (a restart, an update's stop and continue)
 */
export function hostWorld(opts: { store?: Store; clock?: { t: number }; fromHub?: readonly string[]; extra?: Record<string, Sess>; texts?: MailTexts; signIns?: { signedOut(id: string): Promise<string | null> } } = {}) {
  const store = opts.store ?? new Store()
  for (const [id, trusted] of [['p1', true], ['p2', true], ['px', false]] as const) {
    if (!store.projects.listProjects().some((p) => p.id === id)) store.projects.addProject({ id, path: `/${id}`, name: id === 'px' ? 'Pex' : id, trusted })
  }
  const clock = opts.clock ?? { t: NOW }
  const { states, delivered, behaviour, deliver, schedule, advance, to } = deliveryCore(clock)
  const table: Record<string, Sess> = { ...SESSIONS, ...opts.extra }
  /** The question cards each session holds, by request id: what a watch's baseline and its catch-up read */
  const cards = new Map<string, string[]>()
  /** What else a session's info says, as a test sets it (its background work, its state after a failure) */
  const more = new Map<string, Partial<SessionInfo>>()
  /** The lines of a session's own mail to the person, as its conversation shows them (`MailSessions.note`) */
  const notes: { sessionId: string; line: PersonLine }[] = []
  const info = (id: string): SessionInfo | undefined => {
    const s = table[id]
    const pendingQuestions = (cards.get(id) ?? []).map((requestId) => ({ requestId }))
    return s && ({ id, name: s.name, projectId: s.projectId, askedBy: s.askedBy ?? null, ...(opts.fromHub?.includes(id) ? { startedFromHub: true } : {}), kind: s.kind ?? 'worker', state: states.get(id)?.kind === 'busy' ? 'working' : 'idle', pendingQuestions, pendingApproval: null, ...more.get(id) } as unknown as SessionInfo)
  }
  const sessions: HostMailSessions = {
    sessionInfo: info,
    labelOf: (s) => s.name,
    listSessions: () => Object.keys(table).flatMap((id) => info(id) ?? []),
    assistantId: () => 'orc',
    mailSessions: () => ({
      receiver: (id) => (table[id] ? (states.get(id) ?? { kind: 'ready', live: true, quiet: true }) : { kind: 'gone' }),
      note: (sessionId, line) => void notes.push({ sessionId, line }),
      deliver,
    }),
    projectTrusted: (projectId) => store.projects.listProjects().some((p) => p.id === projectId && p.trusted),
    ...(opts.signIns ? { signedOut: opts.signIns.signedOut.bind(opts.signIns) } : {}),
  }
  const m = hostMail(store, sessions, {
    hostId: HOST,
    // The mailbox's tests read facts (`FAKE_MAIL_TEXTS`); tools/mail-texts.test.ts gives the real words
    texts: opts.texts ?? FAKE_MAIL_TEXTS,
    now: () => clock.t,
    delivery: { schedule },
  })
  const row = (id: string, recipient: string) => store.mailbox.messages.recipient(id, recipient)
  /** The `mail` tool as session `id` calls it */
  const tool = mailToolOver(
    () => Object.entries(table).map(([id, s]) => ({ id, name: s.name, projectId: s.projectId, askedBy: s.askedBy ?? null, assistant: s.kind === 'assistant' })),
    m.hooks.mail ?? null,
  )
  return { tool, store, clock, states, delivered, behaviour, advance, endTurn: (id: string) => m.hooks.turnEnded?.(id), to, row, table, cards, more, notes, ...m, mail: m.mailbox, stop: () => m.delivery.stop() }
}
