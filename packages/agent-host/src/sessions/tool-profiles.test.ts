import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { trustedProject } from './trusted-project.test-helpers.js'
import { RESERVED_APP_IDS, type AdapterCapabilities, type ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { HostSessionManager } from '../host-session-manager.js'
import { codeIntelligenceOff, isAppAgent, isOrdinary, wasBuilder, type CodeIntelligenceFacts, type SessionFacts } from './session-facts.js'

/** An ordinary session in a project; each case overrides what makes it different */
const facts = (over: Partial<SessionFacts> = {}): SessionFacts => ({ kind: 'worker', projectId: 'p1', appId: null, builder: false, ...over })

describe('isAppAgent and isOrdinary', () => {
  it('an app agent is a worker with an app stamp that is not the builder', () => {
    expect(isAppAgent({ kind: 'worker', appId: 'app-notes', builder: false })).toBe(true)
    expect(isAppAgent({ kind: 'worker', appId: 'app-notes', builder: true })).toBe(false)
    expect(isAppAgent({ kind: 'worker', appId: null, builder: false })).toBe(false)
    expect(isAppAgent({ kind: 'orchestrator', appId: 'app-notes', builder: false })).toBe(false)
    for (const reserved of RESERVED_APP_IDS) expect(isAppAgent({ kind: 'worker', appId: reserved, builder: false })).toBe(false)
  })

  it('is ordinary only as a worker, in a project, owned by no app: never a builder or an app agent (#2162)', () => {
    expect(isOrdinary(facts())).toBe(true)
    expect(isOrdinary(facts({ kind: 'orchestrator' }))).toBe(false)
    expect(isOrdinary(facts({ kind: 'coordinator' }))).toBe(false)
    expect(isOrdinary(facts({ projectId: null }))).toBe(false)
    expect(isOrdinary(facts({ appId: 'app-notes' }))).toBe(false)
    expect(isOrdinary(facts({ appId: 'app-notes', builder: true }))).toBe(false)
    // A row of the removed control app (#372) is no external app's
    for (const reserved of RESERVED_APP_IDS) expect(isOrdinary(facts({ appId: reserved }))).toBe(true)
    // The builder rule stands on its own: a builder slot is enough, whatever the row's app id says
    for (const appId of [null, ...RESERVED_APP_IDS]) expect(isOrdinary(facts({ appId, builder: true }))).toBe(false)
  })

  it("a builder an earlier build stored is not an app's agent; an app's own agent still is, and an unreadable map names none", () => {
    const stored = JSON.stringify({ 'p1/app-notes': 'b1', '_user/todo': 'u1' })
    const asAgent = (stored: string | null, m: { id: string; appId: string | null; projectId: string | null }) =>
      isAppAgent({ kind: 'worker', appId: m.appId, builder: wasBuilder(stored, m) })
    expect(asAgent(stored, { id: 'b1', appId: 'app-notes', projectId: 'p1' })).toBe(false)
    expect(asAgent(stored, { id: 'u1', appId: 'todo', projectId: null })).toBe(false)
    // Another session of the same app, the same id under another app or project: the app's own agents
    expect(asAgent(stored, { id: 'a1', appId: 'app-notes', projectId: 'p1' })).toBe(true)
    expect(asAgent(stored, { id: 'b1', appId: 'app-notes', projectId: 'p2' })).toBe(true)
    for (const unread of [null, 'not json', '"x"']) expect(asAgent(unread, { id: 'b1', appId: 'app-notes', projectId: 'p1' })).toBe(true)
  })
})

/**
 * The manager hands the adapter the session's tools under its role (tools/roles.ts), whichever tool runs the session and
 * whichever preset it runs under. A fake adapter per tool records what it was handed.
 */
describe('through the manager: the same role under either tool and any preset', () => {
  class Adapter implements AgentAdapter {
    readonly descriptor: AgentAdapter['descriptor']
    readonly capabilities: AdapterCapabilities = {
      approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: false,
    }
    handed: CreateSessionOpts[] = []
    constructor(readonly tool: ToolName) {
      this.descriptor = { name: tool, label: tool, mark: 'X', install: 'x', login: 'x' }
    }
    async detect() {
      return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
    }
    async createSession(opts: CreateSessionOpts, _emit: EventSink): Promise<SessionHandle> {
      this.handed.push(opts)
      return { externalId: null, send() {}, respondApproval: () => true, interrupt() {}, async dispose() {} } as unknown as SessionHandle
    }
  }
  const world = () => {
    const claude = new Adapter('claude')
    const codex = new Adapter('codex')
    const mgr = new HostSessionManager(new Store(), new Map<ToolName, AgentAdapter>([['claude', claude], ['codex', codex]]), () => {})
    return { mgr, adapters: { claude, codex } }
  }

  it.each(['claude', 'codex'] as const)("%s: an ordinary session and an app's agent are both sessions, under safe, normal and auto", async (tool) => {
    const { mgr, adapters } = world()
    const project = await trustedProject(mgr, tmpdir())
    for (const permissionPreset of ['ask', 'auto'] as const) {
      const s = await mgr.createSession({ projectId: project.id, cwd: project.path, tool, permissionPreset })
      expect(adapters[tool].handed.at(-1)?.centraluTools?.role).toBe('session')
      expect(mgr.tools.roleOf(s.id)).toBe('session')
      // A session an app started (M4 D-1, app-mail.test.ts) is an ordinary session to the role table
      const agent = await mgr.createSession({ projectId: project.id, cwd: project.path, tool, permissionPreset, appId: 'app-notes' })
      expect(adapters[tool].handed.at(-1)?.centraluTools?.role).toBe('session')
      expect(mgr.tools.roleOf(agent.id)).toBe('session')
    }
  })

  it('the Assistant is the Assistant under either tool', async () => {
    for (const tool of ['claude', 'codex'] as const) {
      const { mgr, adapters } = world()
      mgr.assistantSlot.configureAssistant(tool)
      const o = await mgr.assistant()
      expect(adapters[tool].handed.at(-1)?.centraluTools?.role).toBe('assistant')
      expect(mgr.tools.roleOf(o.id)).toBe('assistant')
    }
  })

  it('a session that is not here has no role', () => {
    expect(world().mgr.tools.roleOf('no-such-session')).toBeNull()
  })
})

describe('codeIntelligenceOff — which sessions start without a language server (#686)', () => {
  const ci = (over: Partial<CodeIntelligenceFacts> = {}): CodeIntelligenceFacts => ({ kind: 'worker', appId: null, askedBy: null, forkedFrom: null, ...over })

  it('a child starts without it: one sessions start started, a fork, an agent an app asked for', () => {
    expect(codeIntelligenceOff(ci({ askedBy: 'parent' }))).toBe(true)
    expect(codeIntelligenceOff(ci({ forkedFrom: 'busy', askedBy: 'requester' }))).toBe(true)
    // The Assistant's fork has no askedBy (no project of its own): the copy alone makes it a child
    expect(codeIntelligenceOff(ci({ forkedFrom: 'busy' }))).toBe(true)
    expect(codeIntelligenceOff(ci({ appId: 'app-notes' }))).toBe(true)
  })

  it("its caller can keep it on for the task (lsp: true); false is the default said aloud", () => {
    expect(codeIntelligenceOff(ci({ askedBy: 'parent', lsp: true }))).toBe(false)
    expect(codeIntelligenceOff(ci({ askedBy: 'parent', lsp: false }))).toBe(true)
    // A child started in another project has no askedBy there: the start's false is what makes it one
    expect(codeIntelligenceOff(ci({ lsp: false }))).toBe(true)
  })

  it("sessions the person starts keep the person's own setting, whatever else they are", () => {
    expect(codeIntelligenceOff(ci())).toBe(false)
    expect(codeIntelligenceOff(ci({ kind: 'orchestrator' }))).toBe(false)
    // The removed control app's stamp is not an external app's agent (#372)
    expect(codeIntelligenceOff(ci({ appId: RESERVED_APP_IDS[0]! }))).toBe(false)
  })
})
