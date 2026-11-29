import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { RESERVED_APP_IDS, type AdapterCapabilities, type ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import type { Seat } from '../apps/contract.js'
import { Store } from '../dev-services/store.js'
import { SessionManager } from './manager.js'
import { codeIntelligenceOff, isAppAgent, isOrdinary, SEATS, seatFor, toolBundleFor, type CodeIntelligenceFacts, type SeatFacts } from './tool-profiles.js'

/** An ordinary session in a project; each case overrides what makes it different */
const facts = (over: Partial<SeatFacts> = {}): SeatFacts => ({
  kind: 'worker', projectId: 'p1', appId: null, builder: false, assistantChild: false, ...over,
})

describe('seatFor — which seat a session holds (#69, #320)', () => {
  it('the Assistant gets everything, whatever else its row says', () => {
    expect(seatFor(facts({ kind: 'orchestrator', projectId: null }))).toBe(SEATS.assistant)
    // Its kind decides; an app stamp, a builder slot or the Settings switch change nothing
    expect(seatFor(facts({ kind: 'orchestrator', projectId: null, appId: 'a', builder: true }))).toBe(SEATS.assistant)
  })

  it("a coordinator an older build left (#372) still wakes with the coordinator's seat", () => {
    expect(seatFor(facts({ kind: 'coordinator' }))).toBe(SEATS.coordinator)
    expect(seatFor(facts({ kind: 'coordinator', appId: 'control', builder: true }))).toBe(SEATS.coordinator)
  })

  it("a builder session gets its app's check, in a project or in the user folder, even with the reader set off (M4 C-3)", () => {
    expect(seatFor(facts({ appId: 'app-notes', builder: true }))).toBe(SEATS.builder)
    expect(seatFor(facts({ projectId: null, appId: 'app-notes', builder: true }))).toBe(SEATS.builder)
    expect(seatFor(facts({ appId: 'app-notes', builder: true }))).toBe(SEATS.builder)
  })

  it("an ordinary session in a project gets the worker's seat (#320), including a worktree or delegated one that carries no app", () => {
    expect(seatFor(facts())).toBe(SEATS.worker)
  })

  it('a worker outside any project gets nothing', () => {
    expect(seatFor(facts({ projectId: null }))).toBeNull()
  })

  it("the Assistant's child gets the Assistant's child's seat (#2577), and only it", () => {
    expect(seatFor(facts({ projectId: null, assistantChild: true }))).toBe(SEATS.assistantChild)
    // A project's session, the Assistant and a builder keep their own whatever the fact says
    expect(seatFor(facts({ assistantChild: true }))).toBe(SEATS.worker)
    expect(seatFor(facts({ kind: 'orchestrator', projectId: null, assistantChild: true }))).toBe(SEATS.assistant)
    expect(seatFor(facts({ projectId: null, appId: 'app-notes', builder: true, assistantChild: true }))).toBe(SEATS.builder)
  })

  it("an app's agent (M4 D-1) gets nothing: its answer goes back to the app, so it may not read the project's conversations", () => {
    expect(seatFor(facts({ appId: 'app-notes' }))).toBeNull()
  })

  it('a row stamped by the removed control app (#372) is an ordinary session, not an app agent', () => {
    for (const reserved of RESERVED_APP_IDS) expect(seatFor(facts({ appId: reserved }))).toBe(SEATS.worker)
  })

  /*
   * Nor any setting (owner decision 2026-10-20): "Let sessions look at other sessions" is always on, so the reader set
   * depends on what the session is, never on a switch a stored record could still hold off
   */
  it('reads nothing about the tool, the preset or a setting: Claude and Codex under safe, normal or auto share one answer', () => {
    const keys = Object.keys(facts()).sort()
    expect(keys).toEqual(['appId', 'assistantChild', 'builder', 'kind', 'projectId'])
    // A caller still handing the old switch in, off, changes nothing: the rule does not read it
    const withOldSwitch = { ...facts(), sessionTools: false } as SeatFacts
    expect(seatFor(withOldSwitch)).toBe(SEATS.worker)
    expect(isOrdinary(withOldSwitch)).toBe(true)
  })
})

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
})

describe('toolBundleFor — the object behind each seat', () => {
  const calls: string[] = []
  const sources = {
    assistant: () => (calls.push('assistant'), 'full' as const),
    coordinator: (ids: string[]) => (calls.push(`coordinator:${ids.join(',')}`), 'members' as const),
    worker: () => (calls.push('worker'), 'own-project' as const),
    assistantChild: () => (calls.push('assistantChild'), 'own-folder' as const),
  }

  it.each<[string, string, string, Seat]>([
    ['assistant', 'full', 'assistant', SEATS.assistant],
    ['builder', 'full', 'assistant', SEATS.builder],
    ['coordinator', 'members', 'coordinator:s1,s2', SEATS.coordinator],
    ['worker', 'own-project', 'worker', SEATS.worker],
    ['assistantChild', 'own-folder', 'assistantChild', SEATS.assistantChild],
  ])('%s takes %s', (_label, bundle, source, seat) => {
    calls.length = 0
    expect(toolBundleFor(seat, ['s1', 's2'], sources)).toBe(bundle)
    expect(calls).toEqual([source])
  })

  it('a coordinator with no members recorded sees an empty scope, not everything', () => {
    calls.length = 0
    toolBundleFor(SEATS.coordinator, null, sources)
    expect(calls).toEqual(['coordinator:'])
  })

  it('no seat means no bundle, and no source is built', () => {
    calls.length = 0
    expect(toolBundleFor(null, null, sources)).toBeUndefined()
    expect(toolBundleFor(undefined, ['s1'], sources)).toBeUndefined()
    expect(calls).toEqual([])
  })
})

/**
 * The manager hands the adapter the answer this module gives, whichever tool runs the session and whichever
 * preset it runs under. A fake adapter per tool records what it was handed.
 */
describe('through the manager: the same seat under either tool and any preset', () => {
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
    const mgr = new SessionManager(new Store(), new Map<ToolName, AgentAdapter>([['claude', claude], ['codex', codex]]), () => {})
    return { mgr, adapters: { claude, codex } }
  }

  it.each(['claude', 'codex'] as const)('%s: an ordinary session is a worker and an app agent gets nothing, under safe, normal and auto', async (tool) => {
    const { mgr, adapters } = world()
    const project = await mgr.projectCreation.addProject(tmpdir())
    for (const permissionPreset of ['safe', 'normal', 'auto'] as const) {
      const s = await mgr.createSession({ projectId: project.id, cwd: project.path, tool, permissionPreset })
      expect(adapters[tool].handed.at(-1)?.seat).toBe(SEATS.worker)
      expect(mgr.tools.seatOf(s.id)).toBe(SEATS.worker)
      // An app's agent (M4 D-1) runs under safe (app-agents.test.ts); the preset is not what takes its tools away
      const agent = await mgr.createSession({ projectId: project.id, cwd: project.path, tool, permissionPreset, appId: 'app-notes' })
      expect(adapters[tool].handed.at(-1)?.seat).toBeUndefined()
      expect(adapters[tool].handed.at(-1)?.centraluTools).toBeUndefined()
      expect(mgr.tools.seatOf(agent.id)).toBeNull()
    }
  })

  it('the Assistant is the Assistant under either tool', async () => {
    for (const tool of ['claude', 'codex'] as const) {
      const { mgr, adapters } = world()
      mgr.assistantSlot.configureAssistant(tool)
      const o = await mgr.assistant()
      expect(adapters[tool].handed.at(-1)?.seat).toBe(SEATS.assistant)
      expect(mgr.tools.seatOf(o.id)).toBe(SEATS.assistant)
    }
  })
})

describe('codeIntelligenceOff — which sessions start without a language server (#686)', () => {
  const ci = (over: Partial<CodeIntelligenceFacts> = {}): CodeIntelligenceFacts => ({ kind: 'worker', appId: null, builder: false, askedBy: null, forkedFrom: null, ...over })

  it('a child starts without it: one start_agent started, a fork, an agent an app asked for', () => {
    expect(codeIntelligenceOff(ci({ askedBy: 'parent' }))).toBe(true)
    expect(codeIntelligenceOff(ci({ forkedFrom: 'busy', askedBy: 'requester' }))).toBe(true)
    // The Assistant's fork has no askedBy (no project of its own): the copy alone makes it a child
    expect(codeIntelligenceOff(ci({ forkedFrom: 'busy' }))).toBe(true)
    expect(codeIntelligenceOff(ci({ appId: 'app-notes' }))).toBe(true)
  })

  it("its caller can keep it on for the task (start_agent's lsp: true); false is the default said aloud", () => {
    expect(codeIntelligenceOff(ci({ askedBy: 'parent', lsp: true }))).toBe(false)
    expect(codeIntelligenceOff(ci({ askedBy: 'parent', lsp: false }))).toBe(true)
  })

  it("sessions the person starts keep the person's own setting, whatever else they are", () => {
    expect(codeIntelligenceOff(ci())).toBe(false)
    expect(codeIntelligenceOff(ci({ lsp: false }))).toBe(false)
    expect(codeIntelligenceOff(ci({ kind: 'orchestrator' }))).toBe(false)
    // A builder session is the person's own work on their app, not an app's agent
    expect(codeIntelligenceOff(ci({ appId: 'app-notes', builder: true }))).toBe(false)
    // The removed control app's stamp is not an external app's agent (#372)
    expect(codeIntelligenceOff(ci({ appId: RESERVED_APP_IDS[0]! }))).toBe(false)
  })
})
