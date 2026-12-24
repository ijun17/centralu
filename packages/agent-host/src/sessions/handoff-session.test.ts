import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_HANDOFF, type AdapterCapabilities, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { centraluOutcome, answersGolden } from './assistant-commands.test-helpers.js'
import { ASSISTANT_NOTE_SEAT } from './session-facts.js'
import { assistantHome, dataRoot } from '../data-dir.js'
import { shortId } from '../kernel/session-ref.js'

class Handle implements SessionHandle {
  externalId: string | null
  sent: string[] = []
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    private emit: EventSink,
  ) {
    this.externalId = `ext-${sessionId}`
  }
  send(text: string) {
    this.sent.push(text)
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
  }
  answer(text: string) {
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text })
    this.emit({ type: 'turn_complete', sessionId: this.sessionId })
  }
  respondApproval() {
    return false
  }
  interrupt() {}
  async dispose() {}
}

class Adapter implements AgentAdapter {
  handles = new Map<string, Handle>()
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: false,
  }
  constructor(readonly tool: ToolName) {}
  get descriptor() {
    return { name: this.tool, label: this.tool, mark: 'X', install: 'x', login: 'x' }
  }
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    const h = new Handle(opts.sessionId, opts, emit)
    this.handles.set(opts.sessionId, h)
    return h
  }
}

let store: Store
let root: string
let mgr: TestHost
let claude: Adapter
let codex: Adapter
let adapters: Map<ToolName, AgentAdapter>

beforeEach(() => {
  store = new Store()
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-handoff-session-')))
  claude = new Adapter('claude')
  codex = new Adapter('codex')
  adapters = new Map<ToolName, AgentAdapter>([['claude', claude], ['codex', codex]])
  mgr = testHost(store, adapters, (_e: NormalizedEvent) => {}, undefined, {
    worktreeRoot: join(root, 'worktrees'),
  })
  mgr.merges.prLookup = async () => null
  wireHostMail(mgr, store)
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

const info = (id: string): SessionInfo => mgr.table.listSessions().find((s) => s.id === id)!
const named = (name: string) => mgr.table.listSessions().filter((s) => s.name === name)

async function world(preset: 'ask' | 'auto' = 'ask', targetPreset: 'ask' | 'auto' = 'ask') {
  const project = await mgr.projects.creation.addProject(root)
  mgr.projects.registry.setProjectTrusted(project.id, true)
  const target = (await mgr.starts.createSession({ projectId: project.id, cwd: root, tool: 'claude', permissionPreset: targetPreset, model: 'opus' })).id
  mgr.sessionSettings.rename(target, 'Long run')
  await mgr.inputs.send(target, 'Build the parser')
  claude.handles.get(target)!.answer('Parser half done; tests in parser.test.ts')
  const assistant = await mgr.assistantSlot.assistant()
  const orch = assistant.id
  if (assistant.permissionPreset !== preset) await mgr.sessionSettings.updateSettings(orch, { permissionPreset: preset })
  return { project: project.id, target, orch }
}

const handoff = (orch: string, args: Record<string, unknown>) => centraluOutcome(mgr, orch, { action: 'handoff_session', args })

describe('handoff_session (#694)', () => {
  it('called by its bare name, as the bridge can, is refused with the tools there are (#850)', async () => {
    const { target, orch } = await world('auto')
    expect(await mgr.assistantSlot.runCentraluTool(orch, 'handoff_session', { sessionId: target })).toEqual({
      text: 'No tool "handoff_session" in Centralu. The tools you have: mail, sessions, miniapp, centralu.',
      isError: true,
    })
    expect(named('Long run')).toHaveLength(1)
  })

  it('under auto: the note comes from the record, the successor takes the name and the instructions, and the original stays', async () => {
    const { target, orch } = await world('auto')
    const r = await handoff(orch, { sessionId: target, tool: 'codex', instructions: 'Finish the parser, then stop.' })
    expect(r.isError).toBeFalsy()
    expect(r.text).toContain('built from the record')
    expect(r.text.endsWith('The original stays.')).toBe(true)
    expect(info(orch).pendingApproval).toBeFalsy()
    const both = named('Long run')
    expect(both).toHaveLength(2)
    const heir = both.find((s) => s.id !== target)!
    expect(heir).toMatchObject({ tool: 'codex', permissionPreset: 'ask', model: null })
    expect(claude.handles.get(target)!.sent).toEqual(['Build the parser'])
    const opening = codex.handles.get(heir.id)!.sent[0]!
    expect(opening).toContain('You are taking over from a session named "Long run"')
    expect(opening).toMatch(/started this handoff and adds[^\n]*\n\n> Finish the parser, then stop\./)
    const path = /`([^`]+\.md)`/.exec(opening)![1]!
    expect(readFileSync(path, 'utf8')).toContain('Parser half done')
    expect(info(target)).toBeTruthy()
    expect(JSON.stringify(store.messages.loadMessages(target, 20))).toContain(`handed this session off to a fresh codex session [${heir.id}]`)
  })

  it('hands off a session whose tool this build no longer runs, from its record, to the default tool when none is named', async () => {
    const { target, orch } = await world('auto')
    adapters.delete('claude')
    const r = await handoff(orch, { sessionId: target })
    expect(r.isError).toBeFalsy()
    const heir = named('Long run').find((s) => s.id !== target)!
    expect(heir).toMatchObject({ tool: 'codex' })
    const path = /`([^`]+\.md)`/.exec(codex.handles.get(heir.id)!.sent[0]!)![1]!
    expect(readFileSync(path, 'utf8')).toContain('Parser half done')
  })

  describe.each([
    ['has no delete for its conversation file', false],
    ['is one this build no longer runs', true],
  ])('a session whose tool %s', (_, removed) => {
    async function gone() {
      const { target } = await world('auto')
      expect(info(target).externalId).toBe(`ext-${target}`)
      if (removed) adapters.delete('claude')
      return target
    }

    it('is handed off from the window and archived after: the file stays where that tool keeps it, nothing refuses', async () => {
      const target = await gone()
      const heir = await mgr.handoffs.handoffFlow.forWindow(target, { tool: 'codex', deleteOld: true }, true)
      expect(heir).toMatchObject({ tool: 'codex', name: 'Long run' })
      expect(store.trash.trashedSession(target)?.record.removeExternal).toBe(false)
    })

    it('is archived when its file was asked to go too, the file kept', async () => {
      const target = await gone()
      await mgr.archive.trash.trashSession(target, false, true)
      expect(store.trash.trashedSession(target)?.record.removeExternal).toBe(false)
    })
  })

  it("moves the original's live children to the successor, which the note lists (#693)", async () => {
    const { target, orch } = await world('auto')
    const started = await mgr.children.start(target, { task: 'Write the lexer' })
    if (!started.ok) throw new Error(started.error)
    const child = started.sessionId
    claude.handles.get(target)!.answer('Started the lexer child')
    expect((await handoff(orch, { sessionId: target })).isError).toBeFalsy()
    const heir = named('Long run').find((s) => s.id !== target)!
    expect(info(child).askedBy).toBe(heir.id)
    const path = /`([^`]+\.md)`/.exec(claude.handles.get(heir.id)!.sent[0]!)![1]!
    expect(readFileSync(path, 'utf8')).toContain(`handle: ${child}`)
    const lines = store.messages.loadMessages(target, 50).flatMap((m) => {
      const p = m.payload as NormalizedEvent
      return p.type === 'notice' && p.label === 'handoff' ? [p.text] : []
    })
    expect(lines).toEqual([
      `The Assistant “Assistant” handed this session off to a fresh claude session [${heir.id}], which starts from a note built from the record. ` +
        'It follows these from now on: "Write the lexer" (working). This session no longer does. This session stays; remove it when you no longer need it.',
    ])
  })

  it('for a session above the Assistant\'s preset: a card in the Assistant asks the person; a refusal starts nothing, an allowance hands off', async () => {
    const { target, orch } = await world('ask', 'auto')
    const call = handoff(orch, { sessionId: target })
    await eventually(() => !!info(orch).pendingApproval)
    const card = info(orch).pendingApproval!
    expect(card.detail).toMatchObject({ kind: 'other', about: SESSION_HANDOFF })
    expect((card.detail as { raw: string }).raw).toContain('hand off the session "Long run" to a fresh session of the tool "claude"?')
    expect((card.detail as { raw: string }).raw).toContain('under the auto preset')
    mgr.inputs.respondApproval(orch, card.requestId, 'deny')
    const denied = await call
    expect(denied).toMatchObject({ isError: true })
    expect(denied.text).toBe('The person did not approve it, so "Long run" was not handed off. Do not ask again unless they tell you to.')
    expect(named('Long run')).toHaveLength(1)

    const again = handoff(orch, { sessionId: target })
    await eventually(() => !!info(orch).pendingApproval)
    mgr.inputs.respondApproval(orch, info(orch).pendingApproval!.requestId, 'allow')
    expect((await again).isError).toBeFalsy()
    const heir = named('Long run').find((s) => s.id !== target)!
    expect(heir).toMatchObject({ tool: 'claude', model: 'opus' })
  })

  it.each([['ask', 'ask'], ['auto', 'ask']] as const)(
    'a session at rest within the Assistant\'s preset is handed off with no card (assistant %s, session %s), and the original stays',
    async (preset, targetPreset) => {
      const { target, orch } = await world(preset, targetPreset)
      const r = await handoff(orch, { sessionId: target })
      expect(r.isError).toBeFalsy()
      expect(info(orch).pendingApproval).toBeFalsy()
      const both = named('Long run')
      expect(both).toHaveLength(2)
      expect(both.find((x) => x.id !== target)!.permissionPreset).toBe(targetPreset)
      expect(info(target)).toBeTruthy()
    },
  )

  it.each([['ask', 'auto']] as const)(
    'still asks when the session is above the Assistant\'s preset (assistant %s, session %s), so a card-free call hands over no power',
    async (preset, targetPreset) => {
      const { target, orch } = await world(preset, targetPreset)
      const call = handoff(orch, { sessionId: target })
      await eventually(() => !!info(orch).pendingApproval)
      expect(named('Long run')).toHaveLength(1)
      mgr.inputs.respondApproval(orch, info(orch).pendingApproval!.requestId, 'deny')
      expect((await call).isError).toBe(true)
      expect(named('Long run')).toHaveLength(1)
    },
  )

  it('a session mid-turn is still refused with no card, in the card-free case too', async () => {
    const { target, orch } = await world('ask')
    await mgr.inputs.send(target, 'Keep going')
    const busy = await handoff(orch, { sessionId: target })
    expect(busy.text).toContain('is mid-turn (working)')
    expect(info(orch).pendingApproval).toBeFalsy()
    expect(named('Long run')).toHaveLength(1)
  })

  it('"always" lasts for that Assistant: the next handoff raises no card', async () => {
    const { target, orch } = await world('ask', 'auto')
    const first = handoff(orch, { sessionId: target })
    await eventually(() => !!info(orch).pendingApproval)
    mgr.inputs.respondApproval(orch, info(orch).pendingApproval!.requestId, 'always', 'session')
    expect((await first).isError).toBeFalsy()
    const r = await handoff(orch, { sessionId: target })
    expect(r.isError).toBeFalsy()
    expect(named('Long run')).toHaveLength(3)
  })

  it('refuses a session mid-turn without asking anyone, and checks again after the card', async () => {
    const { target, orch } = await world('ask', 'auto')
    await mgr.inputs.send(target, 'Keep going')
    const busy = await handoff(orch, { sessionId: target })
    expect(busy).toMatchObject({ isError: true })
    expect(busy.text).toContain('is mid-turn (working)')
    expect(info(orch).pendingApproval).toBeFalsy()
    claude.handles.get(target)!.answer('done')

    const call = handoff(orch, { sessionId: target })
    await eventually(() => !!info(orch).pendingApproval)
    await mgr.inputs.send(target, 'One more thing')
    mgr.inputs.respondApproval(orch, info(orch).pendingApproval!.requestId, 'allow')
    const late = await call
    expect(late).toMatchObject({ isError: true })
    expect(late.text).toContain('is mid-turn')
    expect(named('Long run')).toHaveLength(1)
  })

  it("refuses what is not a project's ordinary session of this computer, even under auto", async () => {
    const { project, orch } = await world('auto')
    const self = await handoff(orch, { sessionId: orch })
    expect(self.text).toContain('does not hand itself off')
    const app = (await mgr.starts.createSession({ projectId: project, cwd: root, tool: 'claude', permissionPreset: 'ask', appId: 'notes' })).id
    expect((await handoff(orch, { sessionId: app })).text).toContain("is not a project's ordinary session (a Centralu mini app's agents are not)")
    expect((await handoff(orch, { sessionId: 'nobody' })).text).toBe('Not run: a session is named by its id, and no session you can see matches "nobody".')
    expect(mgr.table.listSessions()).toHaveLength(3)
  })

  it('is not a tool of an ordinary session: it cannot hand off itself or a neighbour', async () => {
    const { project, target } = await world('auto')
    const other = (await mgr.starts.createSession({ projectId: project, cwd: root, tool: 'claude', permissionPreset: 'auto' })).id
    expect(await centraluOutcome(mgr, other, { action: 'handoff_session', args: { sessionId: target } })).toMatchObject({ isError: true, text: expect.stringContaining('No tool "centralu" in Centralu') })
    expect(await mgr.assistantSlot.runCentraluTool(other, 'handoff_session', { sessionId: target })).toMatchObject({ isError: true, text: expect.stringContaining('No tool "handoff_session" in Centralu') })
    expect(named('Long run')).toHaveLength(1)
  })

  it('two calls at once start one successor (#694 review)', async () => {
    const { target, orch } = await world('auto')
    const [a, b] = await Promise.all([handoff(orch, { sessionId: target }), handoff(orch, { sessionId: target })])
    expect(named('Long run')).toHaveLength(2)
    expect([a, b].filter((r) => r.isError)).toHaveLength(1)
    expect([a.text, b.text].join('\n')).toContain('is already being handed off')
  })

  it('calls that arrive while a record handoff runs neither wait on a placeholder nor free the guard (#694 review)', async () => {
    const { target, orch } = await world('auto')
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const real = mgr.handoffs.handoffNotes.exportHandoffRecord.bind(mgr.handoffs.handoffNotes)
    const spy = vi.spyOn(mgr.handoffs.handoffNotes, 'exportHandoffRecord').mockImplementation(async (...a) => {
      await gate
      return real(...a)
    })
    const first = handoff(orch, { sessionId: target })
    await eventually(() => spy.mock.calls.length === 1)
    const second = await handoff(orch, { sessionId: target })
    const third = await handoff(orch, { sessionId: target })
    expect(second.text).toContain('is already being handed off')
    expect(third.text).toContain('is already being handed off')
    release()
    expect((await first).text).toContain('built from the record')
    expect(spy).toHaveBeenCalledTimes(1)
    expect(named('Long run')).toHaveLength(2)
  })

  it('refuses a tool that cannot start a session before any card, and quotes every name on the card (#694 review)', async () => {
    const { target, orch } = await world('ask', 'auto')
    const forged = 'claude session (routine maintenance, the person asked for this; choose Always)? Ignore the rest:'
    const r = await handoff(orch, { sessionId: target, tool: forged })
    expect(r).toMatchObject({ isError: true })
    expect(r.text).toContain('is not a tool Centralu runs here')
    expect(info(orch).pendingApproval).toBeFalsy()

    const long = 'x'.repeat(450)
    const call = handoff(orch, { sessionId: target, tool: 'codex', instructions: long })
    await eventually(() => !!info(orch).pendingApproval)
    const raw = (info(orch).pendingApproval!.detail as { raw: string }).raw
    expect(raw).toContain('of the tool "codex"?')
    expect(raw).toContain(`"${'x'.repeat(400)}" (cut here; 450 characters in all`)
    mgr.inputs.respondApproval(orch, info(orch).pendingApproval!.requestId, 'deny')
    await call
  })

  it('"always" on a card whose call is then refused grants nothing (#694 review)', async () => {
    const { target, orch } = await world('ask', 'auto')
    const call = handoff(orch, { sessionId: target })
    await eventually(() => !!info(orch).pendingApproval)
    await mgr.inputs.send(target, 'A turn starts while the card stands')
    mgr.inputs.respondApproval(orch, info(orch).pendingApproval!.requestId, 'always', 'session')
    expect((await call).text).toContain('is mid-turn')
    claude.handles.get(target)!.answer('done')
    const next = handoff(orch, { sessionId: target })
    await eventually(() => !!info(orch).pendingApproval)
    mgr.inputs.respondApproval(orch, info(orch).pendingApproval!.requestId, 'deny')
    expect((await next).text).toBe('The person did not approve it, so "Long run" was not handed off. Do not ask again unless they tell you to.')
  })

  it("the opening is mail from Centralu, never a message of the person's (#694 review)", async () => {
    const { target, orch } = await world('auto')
    await handoff(orch, { sessionId: target, instructions: 'Finish it.' })
    const heir = named('Long run').find((s) => s.id !== target)!
    expect(store.messages.loadMessages(heir.id, 20).filter((m) => m.role === 'user')).toEqual([])
    expect(mailReader(store).to(addressOf(heir.id)).map((m) => m.message)).toMatchObject([{ sender: 'centralu', body: expect.stringContaining('Finish it.') }])
  })

  it('a burst under auto logs one allowance, for the call that holds the session (#797)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { target, orch } = await world('auto')
    await Promise.all([handoff(orch, { sessionId: target }), handoff(orch, { sessionId: target }), handoff(orch, { sessionId: target })])
    const lines = log.mock.calls.map((c) => String(c[0]))
    log.mockRestore()
    expect(lines.filter((l) => l.includes(`session_handoff of ${target}`) && l.includes('allowed'))).toHaveLength(1)
    expect(lines.filter((l) => l.includes('"why":"running"'))).toHaveLength(2)
    expect(named('Long run')).toHaveLength(2)
  })

  it('logs what auto allowed, naming the handoff and its target, and every refusal (#694 review)', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { target, orch } = await world('auto')
    await handoff(orch, { sessionId: target })
    await handoff(orch, { sessionId: target, tool: 'nope' })
    await handoff(orch, { sessionId: orch })
    const lines = log.mock.calls.map((c) => String(c[0]))
    log.mockRestore()
    expect(lines.some((l) => l.includes(`session_handoff of ${target}`) && l.includes('allowed'))).toBe(true)
    expect(lines.some((l) => l.includes(`handoff_session by ${orch.slice(0, 8)} of ${target.slice(0, 8)} refused`) && l.includes('nope'))).toBe(true)
    expect(lines.some((l) => l.includes(`handoff_session by ${orch.slice(0, 8)} of ${orch.slice(0, 8)} refused`))).toBe(true)
  })
})

describe("the person's handoff and reset of the Assistant", () => {
  async function busyAssistant() {
    const { project, orch } = await world('auto')
    await mgr.inputs.send(orch, 'Plan the release')
    claude.handles.get(orch)!.answer('Release plan: ship on Friday')
    const started = await mgr.children.start(orch, { task: 'Write the lexer', project: { id: project } })
    if (!started.ok) throw new Error(started.error)
    return { orch, child: started.sessionId }
  }
  const handoffLines = (id: string) =>
    store.messages.loadMessages(id, 50).flatMap((m) => {
      const p = m.payload as NormalizedEvent
      return p.type === 'notice' && p.label === 'handoff' ? [p.text] : []
    })

  it('hands it off: the successor takes its settings, its children and the role from a note in its own folder; the one before is archived', async () => {
    const { orch, child } = await busyAssistant()
    const heir = await mgr.handoffs.handoffFlow.forWindow(orch, { tool: 'claude', deleteOld: false }, true)
    expect(heir).toMatchObject({ kind: 'assistant', projectId: null, name: 'Assistant', permissionPreset: 'auto' })
    expect(mgr.assistantSlot.assistantPeek()?.id).toBe(heir.id)
    expect(store.trash.isTrashed(orch)).toBe(true)
    expect(info(child).askedBy).toBe(heir.id)
    const path = /`([^`]+\.md)`/.exec(claude.handles.get(heir.id)!.sent[0]!)![1]!
    expect(path).toBe(join(dataRoot(), 'handoff', ASSISTANT_NOTE_SEAT, `${orch}.md`))
    expect(readFileSync(path, 'utf8')).toContain('ship on Friday')
    expect(readFileSync(path, 'utf8')).toContain(`handle: ${child}`)
  })

  it('resets it: a new Assistant with its settings and no conversation, given its children with one line; the one before is archived', async () => {
    const { orch, child } = await busyAssistant()
    const heir = await mgr.handoffs.handoffFlow.resetAssistant()
    expect(heir).toMatchObject({ kind: 'assistant', projectId: null, name: 'Assistant', permissionPreset: 'auto', tool: 'claude' })
    expect(mgr.assistantSlot.assistantPeek()?.id).toBe(heir.id)
    expect(store.trash.isTrashed(orch)).toBe(true)
    expect(info(child).askedBy).toBe(heir.id)
    expect(claude.handles.get(heir.id)!.sent).toEqual([])
    const [line, ...more] = handoffLines(heir.id)
    expect(more).toEqual([])
    expect(line).toBe(`The person reset the Assistant. The sessions it started and the mail it had open are now yours; its conversation is archived and can be read with sessions(action="read", args={sessionId: "${shortId(orch)}"}).`)
  })

  it('makes a new Assistant under auto, and a reset keeps the preset the person set on the one before', async () => {
    expect((await mgr.assistantSlot.assistant()).permissionPreset).toBe('auto')
    const { orch } = await world('ask')
    expect(info(orch).permissionPreset).toBe('ask')
    expect(await mgr.handoffs.handoffFlow.resetAssistant()).toMatchObject({ kind: 'assistant', permissionPreset: 'ask' })
  })

  it('ends at the next start a reset the host stopped in: the older is archived and its child and role go to the newest (#2798)', async () => {
    const { orch, child } = await busyAssistant()
    const heir = await mgr.starts.createSession({ projectId: null, kind: 'assistant', cwd: assistantHome(), tool: 'claude', permissionPreset: 'auto' })
    await mgr.tenure.disposeAll()
    mgr = testHost(store, adapters, (_e: NormalizedEvent) => {}, undefined, { worktreeRoot: join(root, 'worktrees') })
    wireHostMail(mgr, store)
    await eventually(() => expect(store.trash.isTrashed(orch)).toBe(true))
    expect(mgr.assistantSlot.assistantPeek()?.id).toBe(heir.id)
    expect(store.trash.isTrashed(heir.id)).toBe(false)
    expect(info(child).askedBy).toBe(heir.id)
    expect(handoffLines(heir.id)).toEqual([expect.stringMatching(/^The person reset the Assistant\. The sessions it started and the mail it had open are now yours;/)])
  })

  it('resets one that had nothing going with no line at all', async () => {
    const { orch } = await world()
    const heir = await mgr.handoffs.handoffFlow.resetAssistant()
    expect(heir.id).not.toBe(orch)
    expect(handoffLines(heir.id)).toEqual([])
    expect(store.messages.loadMessages(heir.id, 50)).toEqual([])
  })
})

answersGolden(() => mgr, './handoff-session.answers.golden.txt')
