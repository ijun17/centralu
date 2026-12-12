import type { SessionApps, SessionAppTools, SessionToolCalls } from '../contract.js'
import { runTool, servedTools } from '../../tools/runner.js'
import type { SessionDirectory } from '../../kernel/session-ref.js'
import type { MailPort } from '../../mail/port.js'
import { bodyRefusal } from '../../mail/mail.test-helpers.js'
import { TOOL_APPS } from '../../apps/apps.test-helpers.js'
import { osOf } from '../../machines/machines.test-helpers.js'
import { TOOL_USAGE } from '../../usage/usage.test-helpers.js'
import type { AppsPort, SessionsPort } from '../../sessions/port.js'

/**
 * What a recorded session is given in place of a host (#1498): Centralu's own tools and an attached app, answered with fixed words.
 * The tool being recorded is real (its calls, its tool names, how it reads an answer); the host behind the tools is not, so a
 * recording made with these holds the shape of Centralu's tool results but not the data a host would put in them. The
 * answers are fixed so that a replay sends the recording's own lines.
 */

const SESSION = { sessionId: '5e550000-0000-4000-8000-0000000000d0', sessionName: 'Docs worker', tool: 'claude' } as const
const SELF = '5e550000-0000-4000-8000-0000000000a0'

const ASKED = { id: 'm1', sender: 'session:h/5e550000-0000-4000-8000-0000000000d0', senderProject: null, kind: 'message', needsReply: true, replyTo: null, rootId: 'm1', causeId: null, depth: 0, urgent: false, body: 'Which license file should the readme link to?', facts: {}, choices: null, subject: null, dedupeKey: null, origin: 'mail', legacyThread: null, createdAt: 0 } as const
const ROW = { messageId: 'm1', recipient: 'session:h/5e550000-0000-4000-8000-0000000000a0', recipientProject: null, via: null, dueAt: 0, attemptAt: null, deliveredAt: 0, readAt: null, held: null, attempts: 0, lastError: null, givenAgainAt: null, turnSeq: null, settled: null, settledAt: null, answerId: null, reminded: 0, remindedAt: null, releasedAt: null, releasedWhy: null, toldAt: null }
const ITEM = { message: { ...ASKED, facts: {}, choices: null }, row: ROW, to: [ROW], answer: false }

/** The recorded session's mailbox: one mail from the docs worker that needs its reply */
const fakeMailbox: MailPort = {
  view: () => ({ me: ROW.recipient, starter: null, party: () => ({ name: SESSION.sessionName, id: '5e550000' }), message: () => null, owed: () => null }),
  send: async (_c, input) => ({ id: 'm2', to: typeof input.to === 'object' ? ('sessionId' in input.to ? input.to.sessionId : input.to.shownId) : input.to, owed: null }),
  reply: async () => ({ id: 'm2', to: ASKED.sender, answers: ITEM.message, text: 'm2', ended: ITEM.message, withdrawn: [], owed: null }),
  handled: async () => ({ how: 'done', mail: ITEM.message }),
  read: async () => ({ mail: ITEM, answers: null, replies: [] }),
  unread: async () => ({ items: [ITEM], more: 0 }),
  find: async () => [ITEM],
}

/** The ports the scenarios call, answered with fixed words */
function fakePorts(apps?: SessionApps & SessionAppTools): Ports {
  return {
    mail: fakeMailbox,
    sessions: {
      recall: async (_c, query) => ({
        hits: [{ sessionId: SESSION.sessionId, session: SESSION.sessionName, project: 'demo', snippet: `...we settled the ${query} question by keeping the old name...`, seq: 12, at: '2026-01-02' }],
      }),
      read: async () => ({
        ok: true,
        state: 'idle',
        lines: ['[1] person: Rename the helper to parseFlags.', '[2] agent: Renamed it in two files and ran the tests; all pass.'],
      }),
      start: async () => ({ state: 'started', session: { id: SESSION.sessionId, name: SESSION.sessionName }, taskMail: 'h.m_01JTASK', project: null, machine: null, worktree: false }),
      compact: () => ({ state: 'asked', then: false, aside: false, replaced: null, floor: 100_000 }),
    },
    apps: {
      live: () => apps ?? null,
      find: async () => ({ ok: true, apps: [] }),
      reach: async () => ({ ok: false, error: 'no such app.' }),
    },
  }
}

/** What a recorded session's tools reach: the ports a test gives; a call to one it did not give fails */
export type Ports = { mail?: MailPort; sessions?: Partial<Omit<SessionsPort, 'directory'>>; apps?: Partial<AppsPort> }

const missing = (what: string) => () => {
  throw new Error(`not given: ${what}`)
}

/** The fake world's sessions: the session itself and the one it mails and reads */
const directory: SessionDirectory = {
  here: () => [
    { id: SELF, name: 'recorded', project: 'demo', state: 'working', isAssistant: false, startedBy: null },
    { id: SESSION.sessionId, name: SESSION.sessionName, project: 'demo', state: 'idle', isAssistant: false, startedBy: null },
  ],
  archived: () => [],
  remote: () => [],
  heir: () => null,
  sidebar: async () => ({
    projects: [{ id: 'demo', name: 'demo', machine: null, machineId: null, trusted: true }],
    sessions: directory.here().map((s) => ({ ...s, parent: null, lastActive: 0, starred: false })),
  }),
}

/**
 * Centralu's tools of an ordinary session (`session` role) as a host serves them: the real tools over the ports given. What the
 * tools answer is this repository's code, what they reach is `ports`; `dir`: the sessions their names resolve among
 */
export function toolCallsOver(ports: Ports, o: { sessionId?: string; dir?: SessionDirectory } = {}): SessionToolCalls {
  const sessionId = o.sessionId ?? SELF
  const s = ports.sessions ?? {}
  const a = ports.apps ?? {}
  const sessions: SessionsPort = {
    directory: o.dir ?? directory,
    recall: s.recall ?? missing('recall'),
    read: s.read ?? missing('read'),
    start: s.start ?? missing('start'),
    callerRefusal: s.callerRefusal ?? (() => null),
    stop: s.stop ?? missing('stop'),
    archive: s.archive ?? missing('archive'),
    updateSettings: s.updateSettings ?? missing('updateSettings'),
    compact: s.compact ?? missing('compact'),
  }
  const apps: AppsPort = { live: a.live ?? (() => null), find: a.find ?? missing('find'), reach: a.reach ?? missing('reach'), check: a.check ?? missing('check') }
  return {
    role: 'session',
    served: () => servedTools('session'),
    run: (name, input, call) =>
      runTool({ sessionId, role: 'session', me: { id: sessionId, projectId: 'demo' }, mail: ports.mail ?? null, bodyRefusal, machines: { list: () => [], osOf }, usage: TOOL_USAGE, updates: { updateCentraluAsked: async () => ({ ok: false }) }, proposals: { proposeMcpServer: () => ({ ok: true }), proposeSkill: () => ({ ok: true }) }, handoff: { handoffSession: async () => ({ ok: false, refused: { why: 'self' } }) }, projects: { createProjectWhere: async () => ({ ok: false, error: '' }), addFolderWhere: async () => ({ ok: false, error: '' }) }, trust: {} as never, preferences: {} as never, appUpkeep: {} as never, archive: {} as never, housekeeping: {} as never, appsModule: TOOL_APPS, sessions, apps, machineFlow: {} as never, guide: () => ({ assistant: [], session: [] }), ...call }, name, input),
  }
}

/** The tools of an ordinary session over the fixed operations above. `apps`: the session's attached apps */
export function fakeCentraluTools(apps?: SessionApps & SessionAppTools): SessionToolCalls {
  return toolCallsOver(fakePorts(apps))
}

/** What a stand-in tool was handed: the tool's name and the arguments the call carried */
export type Handed = { tool: string; args: unknown }

/**
 * The tools a host answered for in a recording made through one (`host: true`), noting each call that reaches the session's door in
 * `handed`: a call that never reached it, or reached it with other arguments, shows there. The words of the answer are not the
 * recording's, which a replay does not compare.
 */
export function notingCentraluTools(handed: Handed[]): SessionToolCalls {
  const base = fakeCentraluTools()
  return { role: base.role, served: base.served, run: (name, input, call) => (handed.push({ tool: name, args: input }), base.run(name, input, call)) }
}

/**
 * A session's one app with one read-only tool, as its live attachment hands it to an adapter (`SessionApps`) and to
 * Centralu's `app` tool (`SessionAppTools`, #2231)
 */
export function fakeApps(): SessionApps & SessionAppTools {
  const server = 'app-weather'
  const tools = [
    {
      name: 'forecast',
      description: 'The forecast for a city',
      inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
      annotations: { readOnlyHint: true },
    },
  ]
  return {
    current: () => [{ name: 'weather', server, appId: 'weather', title: 'Weather', description: 'Forecasts by city', tools }],
    tools: async () => tools,
    call: async (_server, tool, args) => ({ content: [{ type: 'text', text: tool === 'forecast' ? `Forecast for ${String(args.city)}: sunny, 21 degrees.` : `No such tool: ${tool}` }], isError: tool !== 'forecast' }),
    noteCall: () => {},
    callEnded: () => {},
    cancelAll: () => {},
    close: () => {},
  }
}
