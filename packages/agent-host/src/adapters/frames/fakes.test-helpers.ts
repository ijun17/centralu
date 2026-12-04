import type { CentraluTools, SessionApps, SessionAppTools, SessionToolCalls } from '../contract.js'
import { runTool } from '../../tools/runner.js'
import type { SessionDirectory } from '../../tools/session-ref.js'
import type { MailOps } from '../../mail/session-mail.js'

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
const ITEM = { message: { ...ASKED, facts: {}, choices: null }, row: ROW, to: [ROW] }

/** The recorded session's mailbox: one mail from the docs worker that needs its reply */
const fakeMailbox: MailOps = {
  me: ROW.recipient,
  assistant: false,
  party: () => ({ name: SESSION.sessionName, id: '5e550000' }),
  projectName: (id) => id,
  send: async (input) => ({ id: 'm2', to: input.to }),
  reply: async () => ({ id: 'm2', to: ASKED.sender, answers: ITEM.message }),
  handled: () => ({ how: 'done', mail: ITEM.message }),
  read: () => ({ mail: ITEM, answers: [], replies: [] }),
  unread: () => [ITEM],
  find: () => [ITEM],
}

/** The operations the scenarios call, answered with fixed words */
function fakeOps(apps?: SessionApps & SessionAppTools): CentraluTools {
  const ops: Partial<CentraluTools> = {
    mailbox: () => fakeMailbox,
    listSessions: async () => [{ sessionId: SESSION.sessionId, name: SESSION.sessionName, tool: SESSION.tool, project: 'demo', state: 'idle', preview: '' }],
    recall: async (query) => ({
      hits: [{ sessionId: SESSION.sessionId, session: SESSION.sessionName, project: 'demo', snippet: `...we settled the ${query} question by keeping the old name...`, seq: 12, at: '2026-01-02' }],
    }),
    readSession: async () => ({
      ok: true,
      state: 'idle',
      lines: ['[1] person: Rename the helper to parseFlags.', '[2] agent: Renamed it in two files and ran the tests; all pass.'],
    }),
    startAgent: async () => ({ ok: true, ...SESSION, state: 'working', reported: true }),
    compactSelf: (focus) => ({ text: `Compacting after this turn${focus ? `, keeping: ${focus}` : ''}.` }),
    apps: () => apps ?? null,
    findApps: async () => ({ ok: true, apps: [] }),
    attachApp: async () => ({ ok: false, error: 'no such app.' }),
  }
  return ops as CentraluTools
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
 * Centralu's tools of an ordinary session (`session` role) as a host serves them: the real tools over the operations given. What the
 * tools answer is this repository's code, what they reach is `ops`; `dir`: the sessions their names resolve among
 */
export function toolCallsOver(ops: Partial<CentraluTools>, o: { sessionId?: string; dir?: SessionDirectory } = {}): SessionToolCalls {
  const sessionId = o.sessionId ?? SELF
  return {
    role: 'session',
    run: (name, input, call) =>
      runTool({ sessionId, role: 'session', me: { id: sessionId, projectId: 'demo' }, ops: ops as CentraluTools, dir: o.dir ?? directory, guide: () => ({ assistant: [], session: [] }), building: () => null, ...call }, name, input),
  }
}

/** The tools of an ordinary session over the fixed operations above. `apps`: the session's attached apps */
export function fakeCentraluTools(apps?: SessionApps & SessionAppTools): SessionToolCalls {
  return toolCallsOver(fakeOps(apps))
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
  return { role: base.role, run: (name, input, call) => (handed.push({ tool: name, args: input }), base.run(name, input, call)) }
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
