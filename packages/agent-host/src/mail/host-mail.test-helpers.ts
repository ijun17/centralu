import { sweepSecrets } from '../dev-services/secret-files.js'
import type { SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { FAKE_MAIL_TEXTS } from './mail-texts.test-helpers.js'
import type { MailTexts } from './mail-texts.js'
import { sessionAddress } from '../kernel/address.js'
import { deliveryCore } from './delivery.test-helpers.js'
import { hostMail, type HostMailSessions } from './host-mail.js'
import { mailToolOver } from './mail-tool.test-helpers.js'
import type { NotedLine } from './frame.js'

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

export function hostWorld(opts: { hostId?: string; store?: Store; clock?: { t: number }; fromHub?: readonly string[]; extra?: Record<string, Sess>; texts?: MailTexts; signIns?: { signedOut(id: string): Promise<string | null> }; schedules?: HostMailSessions['schedules']; miniapps?: Map<string, string> } = {}) {
  const store = opts.store ?? new Store()
  for (const [id, trusted] of [['p1', true], ['p2', true], ['px', false]] as const) {
    if (!store.projects.listProjects().some((p) => p.id === id)) store.projects.addProject({ id, path: `/${id}`, name: id === 'px' ? 'Pex' : id, trusted })
  }
  const clock = opts.clock ?? { t: NOW }
  const { states, delivered, behaviour, deliver, schedule, advance, to } = deliveryCore(clock)
  const table: Record<string, Sess> = { ...SESSIONS, ...opts.extra }
  const cards = new Map<string, string[]>()
  const more = new Map<string, Partial<SessionInfo>>()
  const notes: { sessionId: string; line: NotedLine }[] = []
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
    schedules: opts.schedules ?? { startAs: async () => ({ state: 'refused', text: 'starts nothing' }), startForPerson: async () => ({ error: 'starts nothing' }), archiveIfAtRest: async () => ({}), callApp: async () => Promise.reject(new Error('calls nothing')) },
    appName: (app) => (opts.miniapps ?? new Map([['board', 'Board']])).get(app.appId),
  }
  const m = hostMail(store, sessions, {
    hostId: opts.hostId ?? HOST,
    texts: opts.texts ?? FAKE_MAIL_TEXTS,
    now: () => clock.t,
    delivery: { schedule, secrets: { sweep: sweepSecrets } },
  })
  const row = (id: string, recipient: string) => store.mailbox.messages.recipient(id, recipient)
  const tool = mailToolOver(
    () => Object.entries(table).map(([id, s]) => ({ id, name: s.name, projectId: s.projectId, askedBy: s.askedBy ?? null, assistant: s.kind === 'assistant' })),
    m.hooks.mail ?? null,
  )
  return { tool, store, clock, states, delivered, behaviour, advance, endTurn: (id: string) => m.hooks.turnEnded?.(id), to, row, table, cards, more, notes, ...m, mail: m.mailbox, stop: () => m.delivery.stop() }
}
