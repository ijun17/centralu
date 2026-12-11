import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HANDOFF_FROM_ELSEWHERE, PRESET_ASKS, asksAbout, sessionLiveDefaults, type ModelOption, type PresetAction, type SessionInfo, type ToolDefaults } from '@cc/protocol'
import type { ChangeAsker } from '../change-card.js'
import { HandoffFlow, type HandoffFlowHost } from './handoff-flow.js'
import { assistantHome } from '../../data-dir.js'
import { SESSION_TEXTS } from '../../tools/session-texts.js'
import { modulesOver } from '../other-modules.test-helpers.js'

/*
 * The Assistant's handoff_session on its own (#694): the steps a handoff takes, in order, and what each failure on
 * the way leaves (nothing handed off, and the session free to be handed off again). The tool's behaviour over the real
 * sessions module (the card, the note file, the children it moves) is in handoff-session.test.ts.
 */

let meta: Map<string, SessionInfo>
/** Each step the flow took of the sessions, in order */
let steps: string[]
let created: Parameters<HandoffFlowHost['createSession']>[0][]
let answer: Awaited<ReturnType<ChangeAsker['askHost']>>
let auto: boolean
let host: HandoffFlowHost
/** The project's remembered settings by tool, and what its tool lists */
let defaults: Record<string, ToolDefaults>
let listed: ModelOption[]

const target = (extra: Partial<SessionInfo> = {}): SessionInfo => ({
  ...sessionLiveDefaults(),
  id: 't1', projectId: 'p1', kind: 'worker', tool: 'claude', externalId: 'ext-1', name: 'Long run', autoNamed: false, state: 'idle',
  lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: true, model: 'opus', effort: 'high', verbosity: 'low', serviceTier: 'priority',
  permissionPreset: 'ask', importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null,
  ...extra,
}) as SessionInfo

beforeEach(() => {
  meta = new Map([['t1', target()], ['orch', target({ id: 'orch', name: 'Assistant', kind: 'orchestrator', projectId: null, permissionPreset: 'ask' })]])
  steps = []
  created = []
  answer = 'allow'
  auto = false
  defaults = {}
  listed = []
  host = {
    meta,
    sessionTexts: SESSION_TEXTS,
    // A tool this build does not run (`gone`) hands to the scope's default (`ToolRegistry.heirTool`)
    heirTool: (t) => (t.tool === 'gone' ? 'codex' : t.tool),
    toolProblem: async (tool) => {
      steps.push(`toolProblem ${tool}`)
      return tool === 'nope' ? 'no tool is called "nope"' : null
    },
    presetAsks: (_id, action, risky, log) => {
      const asks = asksAbout(auto ? 'auto' : 'ask', action, risky)
      if (!asks && log) steps.push(`allowed ${log}`)
      return asks
    },
    askHost: async (_id, detail) => {
      steps.push(`card ${detail.kind}`)
      return answer
    },
    exportHandoffRecord: async (id, tool) => {
      steps.push(`record ${id} ${tool}`)
      return { text: 'the record', path: '/data/handoff/p1/t1.md' }
    },
    createSession: async (params) => {
      steps.push('create')
      created.push(params)
      return target({ id: 'heir', name: 'New session', tool: params.tool })
    },
    rename: (id, name) => void steps.push(`rename ${id} ${name}`),
    sessionOf: (id) => {
      const m = meta.get(id)
      if (!m) throw new Error(`Session not found: ${id}`)
      return m
    },
    store: { projects: { projectToolDefaults: () => defaults } },
    listModels: async () => ({ supported: listed.length > 0, models: listed }),
    emit: (e) => void steps.push(e.type === 'session_handed_off' ? `handed off ${e.sessionId} -> ${e.to}` : e.type),
    layout: { handedOff: (from, to) => void steps.push(`grid ${from} -> ${to}`) },
    setStarred: (id, starred) => void steps.push(`star ${id} ${starred}`),
    trash: { trashSession: async (id, worktree, external) => void steps.push(`archive ${id} worktree:${worktree} external:${external}`) },
    assistantSlot: {
      assistantPeek: () => meta.get('orch') ?? null,
      roleFollows: (id) => void steps.push(`role ${id}`),
    },
  }
})
afterEach(() => {
  vi.restoreAllMocks()
})

const flowOf = () =>
  new HandoffFlow(host, modulesOver({ projects: { registry: { cwdOf: (projectId: string | null) => `/work/${projectId}` } } }), {
    moveChildren: (from, to, scope) => (steps.push(`move ${from} -> ${to} ${scope}`), []),
  })
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

describe('from the record', () => {
  // A session above the Assistant's own `ask`, so the handoff raises its card (#1509)
  beforeEach(() => void meta.set('t1', target({ permissionPreset: 'auto' })))

  it('asks the person, builds the note, starts the successor with the original\'s settings, and tells the original', async () => {
    quiet()
    const r = await flowOf().handoff('orch', meta.get('t1')!, { instructions: '  keep the tests green  ' })
    expect(r).toEqual({ ok: true, sessionId: 'heir', sessionName: 'Long run', tool: 'claude', from: 't1', path: '/data/handoff/p1/t1.md' })
    expect(steps).toEqual(['toolProblem claude', 'card other', 'record t1 claude', 'create', 'rename heir Long run'])
    expect(created[0]).toMatchObject({
      projectId: 'p1', cwd: '/work/p1', tool: 'claude', model: 'opus', effort: 'high', verbosity: 'low', serviceTier: 'priority', permissionPreset: 'auto',
      initialFrom: { sessionId: 'orch', name: 'Assistant' },
      handoff: { from: 'Long run', note: 'the record', fromSessionId: 't1' },
    })
    expect(created[0]!.initialPrompt).toContain('keep the tests green')
    // The original's one line is written as the successor is made, with what moved (#2360): the flow gives its words
    expect(created[0]!.handedOffBy!('heir')).toEqual({ by: 'Assistant', tool: 'claude', successorId: 'heir' })
  })

  it('to another tool, carries none of the tool-specific settings', async () => {
    quiet()
    await flowOf().handoff('orch', meta.get('t1')!, { tool: 'codex' })
    expect(steps).toContain('record t1 codex')
    expect(created[0]).toMatchObject({ tool: 'codex', permissionPreset: 'auto' })
    for (const k of ['model', 'effort', 'verbosity', 'serviceTier']) expect(created[0]).not.toHaveProperty(k)
  })

  it("from a session whose tool this build does not run, and no tool named: to the scope's default, not refused", async () => {
    quiet()
    meta.set('t1', target({ permissionPreset: 'auto', tool: 'gone' }))
    const r = await flowOf().handoff('orch', meta.get('t1')!, {})
    expect(r).toMatchObject({ ok: true, tool: 'codex' })
    expect(steps).toContain('toolProblem codex')
    expect(created[0]).toMatchObject({ tool: 'codex' })
  })

  it('a record that cannot be read hands nothing off, and leaves the session free to try again', async () => {
    quiet()
    const flow = flowOf()
    host.exportHandoffRecord = async () => {
      throw new Error('the transcript is unreadable')
    }
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'failed', error: 'the transcript is unreadable' } })
    expect(created).toEqual([])
    host.exportHandoffRecord = async () => ({ text: 'the record', path: '/p' })
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true })
  })

  it('a successor that cannot be created is a failure, with no rename, and the session freed', async () => {
    quiet()
    const flow = flowOf()
    host.createSession = async () => {
      steps.push('create')
      throw new Error('the project folder is gone')
    }
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'failed', error: 'the project folder is gone' } })
    expect(steps.slice(-1)).toEqual(['create'])
    // Asked again, it fails the same way, not as a handoff still under way
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'failed', error: 'the project folder is gone' } })
  })
})

// #1509 (owner, 2026-10-24): the card guards nothing for a session at rest whose preset the Assistant has itself
describe('no card when the handoff guards nothing', () => {
  const callerWith = (permissionPreset: SessionInfo['permissionPreset']) =>
    meta.set('orch', target({ id: 'orch', name: 'Assistant', kind: 'orchestrator', projectId: null, permissionPreset }))

  it('hands off without a card when the successor\'s preset (the original\'s) is within the Assistant\'s', async () => {
    quiet()
    callerWith('ask')
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true })
    expect(steps).toEqual(['toolProblem claude', 'allowed session_handoff of t1 (to claude)', 'record t1 claude', 'create', 'rename heir Long run'])
    callerWith('auto')
    steps = []
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true })
    expect(steps).not.toContain('card other')
  })

  // Re-check RM3: the table alone decides, so a row changed changes the handoff
  it('follows PRESET_ASKS.handoff: an ask row flipped to always cards the handoff it would let through', async () => {
    quiet()
    callerWith('ask')
    const rows = PRESET_ASKS.ask as Record<PresetAction, string>
    const row = rows.handoff
    rows.handoff = 'always'
    try {
      await flowOf().handoff('orch', meta.get('t1')!, {})
      expect(steps).toContain('card other')
    } finally {
      rows.handoff = row
    }
  })

  it('asks when the original\'s preset is above the Assistant\'s, or the Assistant cannot be read', async () => {
    quiet()
    callerWith('ask')
    meta.set('t1', target({ permissionPreset: 'auto' }))
    await flowOf().handoff('orch', meta.get('t1')!, {})
    expect(steps).toContain('card other')
    meta.delete('orch')
    steps = []
    await flowOf().handoff('orch', meta.get('t1')!, {})
    expect(steps).toContain('card other')
  })

  it('reads the presets again where the successor starts: an Assistant lowered while the record was built hands nothing off unasked', async () => {
    quiet()
    callerWith('auto')
    meta.set('t1', target({ permissionPreset: 'auto' }))
    host.exportHandoffRecord = async () => {
      callerWith('ask')
      return { text: 'the record', path: '/p' }
    }
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'presetChanged', name: 'Long run' } })
    expect(created).toEqual([])
  })

  it('refuses a session mid-turn with no card all the same', async () => {
    quiet()
    callerWith('ask')
    meta.set('t1', target({ state: 'working' }))
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: false, refused: { why: 'midTurn', sessionId: 't1' } })
    // A card is named in words, as the busy rule names it: the state's own word for one included
    meta.set('t1', target({ state: 'waiting_approval' }))
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: false, refused: { why: 'midTurn', sessionId: 't1', busy: 'approval' } })
    expect(steps).toEqual([])
  })

  it('refuses a session at the end of its turn whose own background work still runs (#2158)', async () => {
    quiet()
    callerWith('ask')
    meta.set('t1', target({ state: 'waiting_input', backgroundTasks: [{ id: 'b1', kind: 'shell', description: 'pnpm verify', status: 'running' }] }))
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'background', name: 'Long run' } })
    expect(steps).toEqual([])
  })

  it('reads the preset after the tool check: one raised while the tool was checked asks', async () => {
    quiet()
    callerWith('ask')
    host.toolProblem = async () => {
      meta.set('t1', target({ permissionPreset: 'auto' }))
      return null
    }
    answer = 'deny'
    expect(await flowOf().handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: false, refused: { why: 'denied' } })
    expect(steps).toContain('card other')
    expect(created).toEqual([])
  })

  it('a card-free call grants no "always": a session above the Assistant asks next', async () => {
    quiet()
    callerWith('ask')
    const flow = flowOf()
    await flow.handoff('orch', meta.get('t1')!, {})
    // A session above the Assistant asks: nothing carried over from the card-free call
    meta.set('t1', target({ permissionPreset: 'auto' }))
    steps = []
    await flow.handoff('orch', meta.get('t1')!, {})
    expect(steps).toContain('card other')
  })
})

describe('the checks and the card', () => {
  // A session above the Assistant's own `ask`, so the handoff raises its card (#1509)
  beforeEach(() => void meta.set('t1', target({ permissionPreset: 'auto' })))

  it('a tool that cannot start a session is refused before any card', async () => {
    quiet()
    expect(await flowOf().handoff('orch', meta.get('t1')!, { tool: 'nope' as never })).toEqual({ ok: false, refused: { why: 'failed', error: 'no tool is called "nope"' } })
    expect(steps).toEqual(['toolProblem nope'])
  })

  it('a refusal or a withdrawn card hands nothing off, and grants no "always"', async () => {
    quiet()
    const flow = flowOf()
    answer = 'deny'
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'denied', name: 'Long run' } })
    answer = null
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'withdrawn' } })
    expect(steps.filter((s) => s.startsWith('record') || s === 'create')).toEqual([])
    // Neither answer counts for the next call: it is asked again
    answer = 'allow'
    steps = []
    await flow.handoff('orch', meta.get('t1')!, {})
    expect(steps).toContain('card other')
  })

  it('"always" lasts for that Assistant only, once a call passed every check', async () => {
    quiet()
    const flow = flowOf()
    answer = 'always'
    await flow.handoff('orch', meta.get('t1')!, {})
    steps = []
    await flow.handoff('orch', meta.get('t1')!, {})
    expect(steps).not.toContain('card other')
    meta.set('orch2', target({ id: 'orch2', name: 'Other assistant', kind: 'orchestrator', projectId: null, permissionPreset: 'ask' }))
    answer = 'allow'
    await flow.handoff('orch2', meta.get('t1')!, {})
    expect(steps).toContain('card other')
  })

  it('reads the target again after the card: one gone or started on a turn meanwhile is not handed off', async () => {
    quiet()
    const flow = flowOf()
    host.askHost = async () => {
      meta.delete('t1')
      return 'allow'
    }
    const t = target({ permissionPreset: 'auto' })
    expect(await flow.handoff('orch', t, {})).toEqual({ ok: false, refused: { why: 'gone', name: 'Long run' } })
    host.askHost = async () => {
      meta.set('t1', target({ state: 'working', permissionPreset: 'auto' }))
      return 'allow'
    }
    expect(await flow.handoff('orch', t, {})).toMatchObject({ ok: false, refused: { why: 'midTurn', name: 'Long run', busy: 'working' } })
    expect(created).toEqual([])
  })

  it('an Assistant the table asks by the time the call holds the session gets nothing, and the session is free again', async () => {
    quiet()
    const flow = flowOf()
    let reads = 0
    host.presetAsks = () => ++reads > 1
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({
      ok: false,
      refused: { why: 'presetChanged', name: 'Long run' },
    })
    expect(created).toEqual([])
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true })
  })

  it('a second call while one runs is refused, so one session gets one successor, and the session is free once it ends', async () => {
    quiet()
    const flow = flowOf()
    let release: (() => void) | undefined
    host.exportHandoffRecord = () => new Promise((resolve) => void (release = () => resolve({ text: 'the record', path: '/p' })))
    const first = flow.handoff('orch', meta.get('t1')!, {})
    await vi.waitFor(() => expect(release).toBeDefined())
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toEqual({ ok: false, refused: { why: 'running', name: 'Long run' } })
    release!()
    expect(await first).toMatchObject({ ok: true, sessionId: 'heir' })
    expect(created).toHaveLength(1)
    host.exportHandoffRecord = async () => ({ text: 'the record', path: '/p' })
    expect(await flow.handoff('orch', meta.get('t1')!, {})).toMatchObject({ ok: true })
  })
})

// The window's handoff in one call (`agents.handoff`, R4): the steps the window took one by one, in the window's order
describe("the window's handoff", () => {
  it('makes the successor, names it, tells the windows, then takes the star off the original and archives it, last', async () => {
    meta.set('t1', target({ starred: true }))
    const heir = await flowOf().forWindow('t1', { tool: 'claude', deleteOld: true }, true)
    expect(heir.id).toBe('heir')
    expect(steps).toEqual([
      'record t1 claude', 'create', 'rename heir Long run', 'grid t1 -> heir', 'handed off t1 -> heir', 'star t1 false', 'archive t1 worktree:false external:true',
    ])
    expect(created[0]).toMatchObject({
      projectId: 'p1', cwd: '/work/p1', tool: 'claude', model: 'opus', effort: 'high', verbosity: 'low', serviceTier: 'priority', permissionPreset: 'ask',
      handoff: { from: 'Long run', note: 'the record', fromSessionId: 't1', removesOriginal: true },
      personsPick: true,
    })
    expect(created[0]).not.toHaveProperty('initialFrom')
    expect(created[0]!.initialPrompt).toContain('/data/handoff/p1/t1.md')
  })

  it('keeps the original when asked to, and a call not from the window is not the person\'s pick', async () => {
    await flowOf().forWindow('t1', { tool: 'claude', deleteOld: false }, false)
    expect(steps).toEqual(['record t1 claude', 'create', 'rename heir Long run', 'grid t1 -> heir', 'handed off t1 -> heir'])
    expect(created[0]!.handoff).not.toHaveProperty('removesOriginal')
    expect(created[0]).not.toHaveProperty('personsPick')
  })

  it("to another tool, starts with the project's remembered settings for it while the tool still lists the model (#107)", async () => {
    defaults = { codex: { model: 'gpt-5', effort: 'medium' } }
    listed = [{ id: 'gpt-5', label: 'GPT-5', efforts: ['medium'], defaultEffort: null, tiers: [] }]
    await flowOf().forWindow('t1', { tool: 'codex', deleteOld: false }, true)
    expect(created[0]).toMatchObject({ tool: 'codex', model: 'gpt-5', effort: 'medium' })
    for (const k of ['verbosity', 'serviceTier']) expect(created[0]).not.toHaveProperty(k)

    // A model the tool no longer lists is dropped with its effort
    listed = [{ id: 'gpt-6', label: 'GPT-6', efforts: [], defaultEffort: null, tiers: [] }]
    created = []
    await flowOf().forWindow('t1', { tool: 'codex', deleteOld: false }, true)
    expect(created[0]!.model).toBeUndefined()
    expect(created[0]!.effort).toBeUndefined()
  })

  it("is the Assistant's rule too: its successor on another tool takes the project's remembered settings", async () => {
    quiet()
    defaults = { codex: { model: 'gpt-5', effort: 'medium' } }
    listed = [{ id: 'gpt-5', label: 'GPT-5', efforts: ['medium'], defaultEffort: null, tiers: [] }]
    await flowOf().handoff('orch', meta.get('t1')!, { tool: 'codex' })
    expect(created[0]).toMatchObject({ tool: 'codex', model: 'gpt-5', effort: 'medium', cwd: '/work/p1' })
  })

  it("refuses what no one may hand off, in the words the Assistant gets, and starts nothing", async () => {
    meta.set('t1', target({ worktree: { path: '/work/p1-wt', branch: 'wt', base: 'main' } }))
    await expect(flowOf().forWindow('t1', { tool: 'claude', deleteOld: true }, true)).rejects.toThrow('"Long run" works in a worktree, and worktree sessions cannot hand off yet: merge or delete it first.')
    meta.set('t1', target({ appId: 'weather' }))
    await expect(flowOf().forWindow('t1', { tool: 'claude', deleteOld: true }, true)).rejects.toThrow(/is not a project's ordinary session/)
    expect(steps).toEqual([])
  })

  it('hands a session off once at a time: a second call while one runs is refused, and the session is free once it ends', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const record = host.exportHandoffRecord
    host.exportHandoffRecord = async (id, tool) => (await held, record(id, tool))
    const flow = flowOf()
    const first = flow.forWindow('t1', { tool: 'claude', deleteOld: true }, true)
    await expect(flow.forWindow('t1', { tool: 'claude', deleteOld: true }, true)).rejects.toThrow('"Long run" is already being handed off.')
    release()
    await first
    expect(created).toHaveLength(1)
    host.exportHandoffRecord = record
    meta.set('t1', target())
    await flow.forWindow('t1', { tool: 'claude', deleteOld: false }, true)
    expect(created).toHaveLength(2)
  })

  it('reads the star after the record is built: one put on meanwhile is taken off with the original', async () => {
    const record = host.exportHandoffRecord
    host.exportHandoffRecord = async (id, tool) => (meta.set('t1', target({ starred: true })), record(id, tool))
    await flowOf().forWindow('t1', { tool: 'claude', deleteOld: true }, true)
    expect(steps).toContain('star t1 false')
  })

  it('archives nothing when the successor cannot start: both stay', async () => {
    host.createSession = async () => {
      throw new Error('Could not start claude session')
    }
    await expect(flowOf().forWindow('t1', { tool: 'claude', deleteOld: true }, true)).rejects.toThrow('Could not start claude session')
    expect(steps).toEqual(['record t1 claude'])
  })
})

// #2783, #2784: the person hands off or resets the Assistant, through the window's one path
describe("the Assistant's handoff and reset", () => {
  const assistantSeat = { projectId: null, kind: 'assistant', cwd: assistantHome(), tool: 'claude', model: 'opus', effort: 'high', permissionPreset: 'ask' }

  it('hands the Assistant off in its home with its settings, the one before going even when asked to stay; another session with no project is refused', async () => {
    meta.set('loose', target({ id: 'loose', projectId: null }))
    await expect(flowOf().forWindow('loose', { tool: 'claude', deleteOld: true }, true)).rejects.toThrow(HANDOFF_FROM_ELSEWHERE)
    expect(steps).toEqual([])
    await flowOf().forWindow('orch', { tool: 'claude', deleteOld: false }, true)
    expect(steps).toEqual([
      'record orch claude', 'create', 'rename heir Assistant', 'grid orch -> heir', 'handed off orch -> heir', 'archive orch worktree:false external:true', 'role heir',
    ])
    expect(created[0]).toMatchObject({ ...assistantSeat, handoff: { from: 'Assistant', note: 'the record', fromSessionId: 'orch', removesOriginal: true } })
  })

  it('resets it: a new Assistant with its settings and no conversation, given what the one before had, which is archived', async () => {
    const heir = await flowOf().resetAssistant()
    expect(heir.id).toBe('heir')
    expect(steps).toEqual([
      'create', 'rename heir Assistant', 'move orch -> heir reset', 'grid orch -> heir', 'handed off orch -> heir', 'archive orch worktree:false external:true', 'role heir',
    ])
    expect(created[0]).toMatchObject(assistantSeat)
    expect(created[0]).not.toHaveProperty('handoff')
    expect(created[0]).not.toHaveProperty('initialPrompt')
    expect(created[0]).not.toHaveProperty('personsPick')
  })

  it('resets nothing with no Assistant, or while it is being handed off', async () => {
    const flow = flowOf()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const record = host.exportHandoffRecord
    host.exportHandoffRecord = async (id, tool) => (await held, record(id, tool))
    const handing = flow.forWindow('orch', { tool: 'claude', deleteOld: true }, true)
    await expect(flow.resetAssistant()).rejects.toThrow('"Assistant" is already being handed off.')
    release()
    await handing
    meta.delete('orch')
    await expect(flow.resetAssistant()).rejects.toThrow('There is no Assistant to reset')
    expect(created).toHaveLength(1)
  })
})

// #2798: a host that stopped between the successor's start and the archive left two Assistants
describe("the end of an Assistant's replace a host left part way", () => {
  it('ends it at the start as a replace ends: the older goes, unstarred, its work and role to the newest; other sessions stay', async () => {
    meta.set('loose', target({ id: 'loose', projectId: null }))
    await flowOf().finishAssistantReplace()
    expect(steps).toEqual([])

    meta.set('orch-old', target({ id: 'orch-old', name: 'Assistant', kind: 'orchestrator', projectId: null, starred: true }))
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const trash = host.trash.trashSession
    host.trash.trashSession = async (...a) => (await held, trash(...a))
    const flow = flowOf()
    const finishing = flow.finishAssistantReplace()
    // A reset while it runs would archive the heir the role then goes to
    await expect(flow.resetAssistant()).rejects.toThrow('"Assistant" is already being handed off.')
    release()
    await finishing
    expect(steps).toEqual([
      'move orch-old -> orch reset', 'grid orch-old -> orch', 'handed off orch-old -> orch', 'star orch-old false', 'archive orch-old worktree:false external:true', 'role orch',
    ])
  })
})
