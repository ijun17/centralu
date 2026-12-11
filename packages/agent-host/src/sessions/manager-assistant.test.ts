/**
 * The host through RPC with an in-memory adapter: the Assistant, its tools and sight.
 * Shared fakes and the world each test starts from are in manager.test-helpers.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { NormalizedEvent, SessionInfo, ToolName, Attachment } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, SessionToolCalls } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { COMMANDS } from '../tools/centralu-tool.js'
import { servedTools } from '../tools/runner.js'
import { shortId } from '../kernel/session-ref.js'
import { plantOldCoordinator } from './old-coordinator.test-helpers.js'
import { createRpcHandler } from '../rpc.js'
import { FakeAdapter, managerWorld, projectDirs, wtRow } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { answersGolden } from './assistant-commands.test-helpers.js'

let store: Store
let adapter: FakeAdapter
let codexAdapter: FakeAdapter
let mgr: TestHost
let events: NormalizedEvent[]
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, codexAdapter, mgr, events, rpc } = managerWorld())
})

const addProject = () => trustedProject(rpc, tmpdir())

/** The mail deliveries a test started, stopped after it */
const deliveries: { stop(): void }[] = []
afterEach(() => {
  for (const d of deliveries.splice(0)) d.stop()
})

/** The host's mail, wired as main.ts wires it. `deliver`: what waits for a session is given it, once it is due */
const mailOn = () => {
  const clock = { t: Date.now() }
  const m = wireHostMail(mgr, store, { now: () => clock.t })
  m.delivery.start()
  deliveries.push(m.delivery)
  return {
    deliver: async (sessionId: string) => {
      clock.t += 60_000
      await m.delivery.process(addressOf(sessionId))
    },
  }
}

/** One action of a Centralu tool, as a session's adapter calls it */
const act = (tools: SessionToolCalls, tool: string, action: string, args: Record<string, unknown> = {}) => tools.run(tool, { action, args })

/** The lines of a `sessions read` (each a JSON object, its notes among them), without its head */
const readLines = async (tools: SessionToolCalls, id: string, args: Record<string, unknown> = {}) =>
  (await act(tools, 'sessions', 'read', { sessionId: id, ...args })).text.split('\n').filter((l) => l.startsWith('{'))

/** A new empty folder for a project of a test's own, removed after the test (#845) */
const projectDir = projectDirs()

/**
 * The Centralu tools (FR-11).
 *
 * **This is the boundary of access scope.** What these tools can see is the whole of what the
 * assistant can do — not blocked by a rule, but by there being nothing else visible to it.
 */
describe("the Centralu tools see only this app's sessions", () => {
  const setup = async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    const orc = (await rpc('assistant.get', {})) as { id: string }
    // The tools are passed to the adapter when the session is created — test that exact instance.
    const tools = adapter.lastCentraluTools!
    return { p, a, orc, tools }
  }

  it('marks itself in the list, so it sees where it stands and never takes itself for another session', async () => {
    const { a, orc, tools } = await setup()
    const list = (await act(tools, 'sessions', 'find')).text
    expect(list).toContain(shortId(a.id))
    expect(list).toContain(`(${shortId(orc.id)}) · resting · you`)
  })

  it('mail to a session by its id reaches it', async () => {
    const { deliver } = mailOn()
    const { a, tools } = await setup()
    const r = await act(tools, 'mail', 'send', { to: a.id, text: 'fix the test', needsReply: false })
    expect(r.isError).toBeFalsy()
    const id = / as (\S+)\.(?: |$)/.exec(r.text)![1]!
    expect(mailReader(store).message(id)?.body).toBe('fix the test')
    await deliver(a.id)
    // The turn it wakes into names the message, which its mail read shows
    expect(adapter.handleOf(a.id)!.sent.some((t) => t.includes(id))).toBe(true)
  })

  it('an unknown session returns a reason — it is not swallowed silently', async () => {
    mailOn()
    const { tools } = await setup()
    expect(await act(tools, 'mail', 'send', { to: 'someone-elses-session-id', text: 'hi', needsReply: false })).toEqual({
      text: 'Not sent: a session is named by its id, and no session you can see matches "someone-elses-session-id".',
      isError: true,
    })
  })

  it('mail send takes a session by its id, never by its name: a name is answered with the sessions it may mean, and sends nothing (#2603)', async () => {
    const { deliver } = mailOn()
    const { p, a, tools } = await setup()
    await rpc('sessions.rename', { sessionId: a.id, name: 'x-worker' })
    const send = (to: string, text: string) => act(tools, 'mail', 'send', { to, text, needsReply: false })
    // What reached a session: the mail written to it, and the turn its delivery woke it into, which names each message
    const sentTo = (id: string, text: string) =>
      mailReader(store).to(addressOf(id)).some(({ message }) => message.body === text && (adapter.handleOf(id)?.sent ?? []).some((s) => s.includes(message.id)))
    const byName = await send('x-worker', 'by name')
    expect(byName.isError).toBe(true)
    expect(byName.text).toMatch(/^Not sent: a session is named by its id\. Sessions matching "x-worker":/)
    expect(byName.text).toContain(`"x-worker" (${shortId(a.id)})`)
    const twin = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('sessions.rename', { sessionId: twin.id, name: 'x-worker' })
    const both = await send('x-worker', 'which one')
    expect(both.isError).toBe(true)
    for (const id of [a.id, twin.id]) expect(both.text).toContain(`"x-worker" (${shortId(id)})`)
    expect((await send(shortId(a.id), 'by short id')).text).toMatch(/^Sent /)
    await deliver(a.id)
    await deliver(twin.id)
    expect(sentTo(a.id, 'by short id')).toBe(true)
    for (const id of [a.id, twin.id]) for (const text of ['by name', 'which one']) expect(sentTo(id, text), text).toBe(false)
  })

  describe('an archived session the caller still has the id of', () => {
    const staleWorld = async () => {
      const { p, a, tools } = await setup()
      await rpc('sessions.rename', { sessionId: a.id, name: 'Fix login' })
      await rpc('agents.deleteSession', { sessionId: a.id })
      const b = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
      await rpc('sessions.rename', { sessionId: b.id, name: 'Fix login' })
      return { old: a.id, now: b.id, tools }
    }

    it('mail send says it is archived and how to read what it did, and sends nothing', async () => {
      mailOn()
      const { old, now, tools } = await staleWorld()
      const sentBefore = adapter.handleOf(now)?.sent.length ?? 0
      expect(await act(tools, 'mail', 'send', { to: old, text: 'hi', needsReply: false })).toEqual({
        text: `Not sent: "Fix login" (${shortId(old)}) is archived, and an archived session gets no mail. It can still be read with sessions(action="read", args={sessionId: "${shortId(old)}"}).\nInstead: start a new session.`,
        isError: true,
      })
      expect(adapter.handleOf(now)?.sent.length ?? 0).toBe(sentBefore)
    })

    it('gives mail to a handed-off one to the live session it went to, and names that session for a read', async () => {
      mailOn()
      const { p, tools } = await setup()
      const make = async (name: string) => {
        const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
        await rpc('sessions.rename', { sessionId: s.id, name })
        return s.id
      }
      const [a, b] = [await make('Step one'), await make('Step two')]
      store.messages.appendMessages([{ sessionId: b, seq: 101, role: 'system', kind: 'marker', payload: { type: 'handoff', sessionId: b, seq: 101, from: 'x', note: 'n', fromSessionId: a }, ts: 1 }])
      await rpc('agents.deleteSession', { sessionId: a })
      // The mail goes to the session that took over, and the answer says so
      const sent = await act(tools, 'mail', 'send', { to: a, text: 'hi', needsReply: false })
      expect(sent.isError).toBeFalsy()
      expect(sent.text).toMatch(new RegExp(`^Sent to "Step two" \\(${shortId(b)}\\) as \\S+: it took over from ${shortId(a)} by handoff, so use ${shortId(b)} from now on\\. It needs no reply\\.$`))
      const read = await act(tools, 'sessions', 'read', { sessionId: a })
      expect(read.isError).toBeFalsy()
      expect(read.text.split('\n')[0]).toBe(`"Step one" (${shortId(a)}), archived, handed off to "Step two" (${shortId(b)}):`)
    })

    it('sessions read reads it, said to be archived', async () => {
      const { old, tools } = await staleWorld()
      const r = await act(tools, 'sessions', 'read', { sessionId: old })
      expect(r.isError).toBeFalsy()
      expect(r.text.split('\n')[0]).toBe(`"Fix login" (${shortId(old)}), archived:`)
    })

    // #2594: a name runs nothing; it is answered with the live sessions of that name, never an archived one
    it("the Assistant's sessions read answers a name with the live sessions it may mean", async () => {
      const { old, now, tools } = await staleWorld()
      const r = await act(tools, 'sessions', 'read', { sessionId: 'Fix login' })
      expect(r.isError).toBe(true)
      expect(r.text).toContain(`"Fix login" (${shortId(now)})`)
      expect(r.text).not.toContain(shortId(old))
    })
  })

  it('cannot send to itself', async () => {
    mailOn()
    const { orc, tools } = await setup()
    expect(await act(tools, 'mail', 'send', { to: orc.id, text: 'to me', needsReply: false })).toEqual({ text: `Not sent: no session you can see has the id "${orc.id}".`, isError: true })
  })

  // Streaming chunks are stored as one message (#66): sessions read reads the finished sentence, not chunks
  it('sessions read gathers chunks into one line and returns it', async () => {
    const { a, tools } = await setup()
    const h = adapter.handleOf(a.id)!
    for (const part of ['first half ', 'second half']) h.emitDelta(part)
    h.finishTurn()
    await new Promise((r) => setTimeout(r, 0))

    // A timestamp is prefixed — what is being checked is whether the chunks were joined.
    expect((await readLines(tools, a.id)).some((l) => l.includes('"role":"assistant"') && l.includes('first half second half'))).toBe(true)
  })

  /*
   * The problem where a tool call's body buried the conversation (dogfooding: with a limit of 50,
   * most of it was the full text of a python script and a commit message). Folded to one line.
   */
  it('sessions read folds tool calls', async () => {
    const { a, tools } = await setup()
    const h = adapter.handleOf(a.id)!
    h.emitToolCall('Bash', 'python3 - <<EOF\na very long script body\nsecond line\nEOF')
    await new Promise((r) => setTimeout(r, 0))

    const folded = (await readLines(tools, a.id)).join('\n')
    expect(folded).not.toContain('second line')
    expect(folded).toContain('python3')
  })

  /*
   * #1480: 40 lines of up to 2,000 characters came back as about 80,000 characters in one call. A call has a total, the
   * newest lines that fit, and says how far it reached and the call that reads on
   */
  describe('sessions read has a total budget', () => {
    const long = (i: number) => `message #${i} `.padEnd(1900, 'x')
    const total = (lines: string[]) => lines.join('\n').length

    const texts = (lines: string[]) => lines.filter((l) => !l.startsWith('{"note"')).map((l) => (JSON.parse(l) as { text: string }).text.slice(0, 40))

    it('returns at most 12,000 characters in all, notes included, and following its notes back shows every line once', async () => {
      const { a, tools } = await setup()
      for (let i = 1; i <= 30; i++) await rpc('agents.send', { sessionId: a.id, text: long(i) })
      let lines = await readLines(tools, a.id, { turns: 20 })
      expect(total(lines)).toBeLessThanOrEqual(12_000)
      expect(lines.at(-1)).toContain('echo:message #30 ')
      expect(JSON.parse(lines[0]!).note).toMatch(/^Stopped at the 12000-character budget: \d+ older lines of this read are not shown\. sessions\(action="read", args=\{sessionId: "…", before: \d+\}\) reads on/)
      // Each note names where the next read starts; the lines of all of them, put together, are the session once over
      const seen: string[] = []
      for (let reads = 0; reads < 20; reads++) {
        seen.unshift(...texts(lines))
        const before = /before: (\d+)/.exec(lines[0]!)?.[1]
        if (before === undefined) break
        lines = await readLines(tools, a.id, { turns: 20, before: Number(before) })
        expect(total(lines)).toBeLessThanOrEqual(12_000)
      }
      expect(new Set(seen).size).toBe(seen.length)
      expect(seen).toHaveLength(60)
      expect(seen[0]).toContain('message #1 ')
    })

    it('a read around a spot is followed back with before and forward with from, with nothing twice', async () => {
      const { a, tools } = await setup()
      for (let i = 1; i <= 30; i++) await rpc('agents.send', { sessionId: a.id, text: long(i) })
      // The user row of the 15th send is seq 29
      const mid = await readLines(tools, a.id, { turns: 20, around: 29 })
      expect(total(mid)).toBeLessThanOrEqual(12_000)
      const shown = texts(mid)
      expect(shown.some((t) => t.includes('message #15 '))).toBe(true)
      const older = /before: (\d+)/.exec(mid[0]!)![1]!
      const newer = /from: (\d+)/.exec(mid.at(-1)!)![1]!
      const back = texts(await readLines(tools, a.id, { turns: 20, before: Number(older) }))
      const forward = texts(await readLines(tools, a.id, { turns: 20, from: Number(newer) }))
      expect(back.filter((t) => shown.includes(t))).toEqual([])
      expect(forward.filter((t) => shown.includes(t))).toEqual([])
      // The line the forward read starts at is the one after the last shown, and the back read ends at the one before the first
      expect(forward[0]).not.toBe(shown.at(-1))
      expect(back.at(-1)).not.toBe(shown[0])
    })

    it('says nothing when everything fits, and fills a read around a spot from both sides', async () => {
      const { a, tools } = await setup()
      for (let i = 1; i <= 30; i++) await rpc('agents.send', { sessionId: a.id, text: long(i) })
      expect((await readLines(tools, a.id, { turns: 2 })).some((l) => l.startsWith('{"note"'))).toBe(false)
      // Around "message #15" (the user row of the 15th send is seq 29): the spot is there, with lines on both sides
      const mid = (await readLines(tools, a.id, { turns: 20, around: 29 })).join('\n')
      expect(mid).toContain('message #15 ')
      expect(mid).toContain('message #14 ')
      expect(mid).toContain('message #16 ')
      expect(mid).toContain('older lines of this read are not shown')
      expect(mid).toContain('newer lines of this read are not shown')
    })
  })

  // A session reads itself: the Assistant is one of this app's sessions
  it("sessions read also only reads this app's sessions, itself included", async () => {
    const { orc, tools } = await setup()
    expect((await act(tools, 'sessions', 'read', { sessionId: 'someone-elses-session' })).text).toMatch(/^Not read: a session is named by its id, and no session you can see matches "someone-elses-session"\./)
    expect((await act(tools, 'sessions', 'read', { sessionId: orc.id })).text).toMatch(new RegExp(`^"Assistant" \\(${orc.id.slice(0, 8)}\\):`))
  })

  /*
   * The worst case is a session that looks like an Assistant on the outside but has neither
   * the tools nor the role. The codex adapter does not yet consume centraluTools, so
   * switching to it is blocked.
   */
  it('the Assistant can also switch to codex (tools attach through the bridge)', async () => {
    const { orc } = await setup()
    const r = await mgr.processes.switchTool(orc.id, 'codex')
    expect(r.tool).toBe('codex')
  })

  /*
   * The bridge is a separate process, so anything with the token can call it. Letting that door
   * give one session the Assistant's commands turns access scope into a promise instead of a
   * structural guarantee.
   */
  it("the tool-execution door runs a session's own role's tools: the Centralu commands are the Assistant's alone", async () => {
    const { a, orc } = await setup()
    const refused = { text: 'No tool "centralu" in Centralu. The tools you have: mail, sessions, app.', isError: true }
    expect(await mgr.assistantSlot.runCentraluTool(a.id, 'centralu', { action: 'list_projects' })).toEqual(refused)
    // An "off" an older window sends changes nothing (2026-10-20)
    await rpc('prefs.set', { patch: { sessionTools: false } })
    expect(await mgr.assistantSlot.runCentraluTool(a.id, 'centralu', { action: 'list_projects' })).toEqual(refused)
    // It does not see the Assistant, so it cannot stop it
    expect((await mgr.assistantSlot.runCentraluTool(a.id, 'sessions', { action: 'stop', args: { sessionId: orc.id } })).isError).toBe(true)
    expect((await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'find' })).text).toContain(shortId(a.id))
    expect((await mgr.assistantSlot.runCentraluTool(orc.id, 'centralu', { action: 'list_projects' })).text).not.toMatch(/^No tool/)
  })

  it('a plain session can be switched', async () => {
    const { a } = await setup()
    const r = await mgr.processes.switchTool(a.id, 'codex')
    expect(r.tool).toBe('codex')
    // The new tool does not know the old conversation — it severs the thread to continue from.
    expect(r.externalId).toBeNull()
  })

  /**
   * The Assistant is the one resident counterpart the app has — switching tools must not make
   * it a stranger meeting for the first time. The tool's own context cannot be brought back, but
   * our record survives it, so a summary of the past conversation is handed to the new process
   * (a handoff, not a resume).
   */
  it('an Assistant that switched tools inherits the past conversation', async () => {
    const orc = await mgr.assistantSlot.assistant()
    await mgr.inputs.send(orc.id, 'Look at the Alpha project status')
    mgr.parts.store.messages.appendMessages([
      {
        sessionId: orc.id, seq: mgr.parts.store.messages.nextSeq(orc.id), role: 'assistant', kind: 'text',
        payload: { text: 'Alpha has two tests failing.' }, ts: Date.now(),
      },
    ])

    await mgr.processes.switchTool(orc.id, 'codex')
    await mgr.processes.resumeSession(orc.id)

    const handed = codexAdapter.lastOpts?.systemPromptAppend ?? ''
    expect(handed).toContain('Past conversation')
    expect(handed).toContain('Alpha project status')
    expect(handed).toContain('two tests failing')
    // The role travels with it too — memory alone, without knowing who it is, is only half of it.
    expect(handed).toContain('Assistant')
  })

  it("an old row that has a source is not carried into the Assistant's handoff memory", async () => {
    const orc = await mgr.assistantSlot.assistant()
    mgr.parts.store.messages.appendMessages([
      {
        sessionId: orc.id, seq: mgr.parts.store.messages.nextSeq(orc.id), role: 'user', kind: 'text',
        payload: { text: 'HOSTILE_LEGACY_FROM_SENTINEL', from: { sessionId: 'worker-1', name: 'worker' } }, ts: Date.now(),
      },
      {
        sessionId: orc.id, seq: mgr.parts.store.messages.nextSeq(orc.id) + 1, role: 'user', kind: 'text',
        payload: { text: 'HUMAN_MEMORY_CONTROL' }, ts: Date.now(),
      },
    ])

    await mgr.processes.switchTool(orc.id, 'codex')
    await mgr.processes.resumeSession(orc.id)

    const handed = codexAdapter.lastOpts?.systemPromptAppend ?? ''
    expect(handed).not.toContain('HOSTILE_LEGACY_FROM_SENTINEL')
    expect(handed).toContain('HUMAN_MEMORY_CONTROL')
  })

  /**
   * A model id is the tool's own vocabulary.
   *
   * Measured (smoke-switch-tool): switching a session that had sonnet selected in claude over to
   * codex launched the process fine, but the first turn died with a 400 —
   * "The 'sonnet' model is not supported when using Codex with a ChatGPT account." Tool switching
   * itself was not broken; it was carrying over a value that only means something to the
   * original tool.
   */
  it("switching tools drops model, effort, verbosity, and tier — words not in the other tool's dictionary", async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask', model: 'sonnet', effort: 'max',
    })) as { id: string }

    const r = await mgr.processes.switchTool(s.id, 'codex')
    expect(r.model).toBeNull()
    expect(r.effort).toBeNull()
    expect(r.verbosity).toBeNull()
    expect(r.serviceTier).toBeNull()
    // What the adapter receives on the next wake-up must be empty too — clearing only the stored value would
    // be half a fix.
    await mgr.processes.resumeSession(s.id)
    expect(codexAdapter.lastOpts?.model).toBeUndefined()
    expect(codexAdapter.lastOpts?.effort).toBeUndefined()
    // Permission is a policy the person set, so it survives across tools.
    expect(codexAdapter.lastOpts?.permissionPreset).toBe('ask')
  })

  it("a plain session gets the session role's tools even after an older window sent the switch off (always on, 2026-10-20)", async () => {
    const p = await addProject()
    await rpc('prefs.set', { patch: { sessionTools: false } })
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    expect(adapter.lastCentraluTools?.role).toBe('session')
    expect(mgr.tools.roleOf(s.id)).toBe('session')
  })

  /*
   * The problem where reading at the seq a find pointed to showed only the tail end of the
   * window. When around is given, that spot must land **in the middle of the window** —
   * otherwise the "found it but cannot get there" state remains.
   */
  it("sessions read's around centers that spot and cuts around it", async () => {
    const { a, tools } = await setup()
    // 30 human turns + 30 replies = seq 1..60 (each send pairs a user row with an echo delta)
    for (let i = 1; i <= 30; i++) await rpc('agents.send', { sessionId: a.id, text: `message #${i}` })

    // The seq of "message #15" is 29 (the i-th send's user row is 2i-1)
    const joined = (await readLines(tools, a.id, { turns: 5, around: 29 })).join('\n')
    expect(joined).toContain('message #15')
    // Evidence it did not just cut the tail — the very end must not be in the window.
    expect(joined).not.toContain('message #30')
  })
})

/**
 * The tools every ordinary session gets (#320): the session role (tools/roles.ts).
 *
 * Owner decision 2026-10-05: on by default, no role-changing instructions. Since #984 (owner decision 2026-10-17) it reads
 * every project's sessions, on this computer and the linked machines, but never the Assistant's; it stops and archives only
 * the sessions it started, and the Centralu commands stay with the Assistant.
 */
describe("an ordinary session's tools (#320)", () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const project = async () => {
    const path = mkdtempSync(join(tmpdir(), 'cc-reader-'))
    dirs.push(path)
    return trustedProject(rpc, path)
  }
  const session = async (p: { id: string; path: string }, name: string) => {
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('sessions.rename', { sessionId: s.id, name })
    return { id: s.id, tools: adapter.lastCentraluTools!, opts: adapter.lastOpts! }
  }
  const setup = async () => {
    const shop = await project()
    const other = await project()
    const orc = await mgr.assistantSlot.assistant()
    const b = await session(other, 'other-project')
    await rpc('agents.send', { sessionId: b.id, text: 'the zanzibar secret lives here' })
    const a2 = await session(shop, 'sibling')
    await rpc('agents.send', { sessionId: a2.id, text: 'we chose pgdump for the backup' })
    const a1 = await session(shop, 'me')
    return { shop, other, orc, a1, a2, b }
  }

  it('attaches the session role at creation and wake, with no directing role', async () => {
    const { a1 } = await setup()
    expect(a1.tools.role).toBe('session')
    // No role is handed over with it — an ordinary session stays an ordinary session
    expect(a1.opts.systemPromptAppend).toBeUndefined()
    expect(mgr.tools.roleOf(a1.id)).toBe('session')

    await mgr.tenure.disposeAll()
    await rpc('agents.send', { sessionId: a1.id, text: 'wake up' })
    expect(adapter.lastOpts?.sessionId).toBe(a1.id)
    expect(adapter.lastOpts?.centraluTools?.role).toBe('session')

    // What the bridge (Codex) is offered: the session role's tools
    const offered = ((await rpc('assistant.tools', { sessionId: a1.id })) as { name: string }[]).map((t) => t.name)
    expect(offered).toEqual(['mail', 'sessions', 'app'])
  })

  it("finds and reads every project's sessions, its own project's first, but never the Assistant (#984)", async () => {
    const { a1, a2, b, orc } = await setup()
    const listed = (await act(a1.tools, 'sessions', 'find')).text
    expect(listed).toContain(`"sibling" (${shortId(a2.id)})`)
    expect(listed).toContain(`"other-project" (${shortId(b.id)})`)
    expect(listed.indexOf(shortId(a2.id))).toBeLessThan(listed.indexOf(shortId(b.id)))
    expect(listed).not.toContain(shortId(orc.id))

    expect((await act(a1.tools, 'sessions', 'read', { sessionId: a2.id })).isError).toBeFalsy()
    expect((await act(a1.tools, 'sessions', 'read', { sessionId: b.id })).text).toContain('zanzibar')
    expect((await act(a1.tools, 'sessions', 'read', { sessionId: orc.id })).text).toMatch(new RegExp(`^Not read: no session you can see has the id "${orc.id}"\\.`))

    const pgdump = (await act(a1.tools, 'sessions', 'find', { words: 'pgdump' })).text
    expect(pgdump).toContain('In past conversations, 1 matches in 1:')
    expect(pgdump).toContain(`"sibling" (${shortId(a2.id)})`)

    // The same through the bridge's door — what a Codex session would call
    const viaBridge = await mgr.assistantSlot.runCentraluTool(a1.id, 'sessions', { action: 'read', args: { sessionId: shortId(b.id) } })
    expect(viaBridge.isError).toBeFalsy()
    expect(viaBridge.text).toContain('zanzibar')
    const recalled = await mgr.assistantSlot.runCentraluTool(a1.id, 'sessions', { action: 'find', args: { words: 'zanzibar' } })
    expect(recalled.text).toContain(`"other-project" (${shortId(b.id)})`)
    expect(recalled.text).toMatch(new RegExp(`Next: sessions\\(action="read", args=\\{sessionId: "${shortId(b.id)}", around: \\d+\\}\\) opens it there\\.`))
    expect(recalled.text).not.toContain(shortId(orc.id))
  })

  // #2594: a name runs nothing; it is answered with the sessions it reads of that name, and the Assistant is none of them
  it('answers a name with the sessions it reads of that name, and reads an archived one by its id', async () => {
    const { shop, a1, a2, b, orc } = await setup()
    const read = async (id: string) => mgr.assistantSlot.runCentraluTool(a1.id, 'sessions', { action: 'read', args: { sessionId: id } })
    const sibling = await read('sibling')
    expect(sibling.isError).toBe(true)
    expect(sibling.text).toContain(`"sibling" (${shortId(a2.id)})`)
    expect((await read('other-project')).text).toContain(`"other-project" (${shortId(b.id)})`)
    expect(await read(orc.name)).toEqual({
      text: `Not read: a session is named by its id, and no session you can see matches "${orc.name}".\nInstead: sessions(action="find", args={words: "${orc.name}"}) lists the sessions you can read.`,
      isError: true,
    })
    const gone = await session(shop, 'gone work')
    await rpc('agents.send', { sessionId: gone.id, text: 'the gone words' })
    await rpc('agents.deleteSession', { sessionId: gone.id })
    const archived = await read(gone.id)
    expect(archived.text.split('\n')[0]).toBe(`"gone work" (${shortId(gone.id)}), archived:`)
    expect(archived.text).toContain('the gone words')
  })

  it('stops and archives only the sessions it started, and has no Centralu commands', async () => {
    const { a1, a2 } = await setup()
    for (const action of ['stop', 'archive'] as const) {
      const r = await act(a1.tools, 'sessions', action, { sessionId: a2.id })
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(new RegExp(`^Not (stopped|archived): "sibling" \\(${shortId(a2.id)}\\) was started by the person, not by you\\. You can ${action} only sessions you started\\.`))
    }
    expect(adapter.handleOf(a2.id)!.disposed).toBe(false)
    expect(mgr.table.listSessions().some((s) => s.id === a2.id)).toBe(true)
    expect((await act(a1.tools, 'centralu', 'list_projects')).text).toMatch(/^No tool "centralu" in Centralu/)
  })

  /*
   * Provenance (#90) asks "does the source direct sessions?", not "does it have any tools". An ordinary session
   * holds tools but directs nothing, so words it is the source of still reach a directing session as
   * a host-authored notice, exactly as they did when ordinary sessions had no tools at all.
   */
  it("is still an ordinary worker to provenance: words it sources reach the Assistant as a notice, not as text", async () => {
    const { a1, orc } = await setup()
    await mgr.inputs.send(orc.id, 'READER_SOURCED_SENTINEL', undefined, { sessionId: a1.id, name: 'me' })
    const sent = adapter.handleOf(orc.id)!.sent
    expect(sent.some((t) => t.includes('READER_SOURCED_SENTINEL'))).toBe(false)
    expect(sent.some((t) => t.startsWith('[Centralu] Notice: "me"') && t.includes(shortId(a1.id)))).toBe(true)
  })

  /*
   * Owner decision 2026-10-20: the tools are always on. An "off" stored by an earlier build, or sent by an older window, is
   * not read: a live session keeps answering and a new one gets them
   */
  it('cannot be turned off: an "off" stored before or sent by an older window changes nothing', async () => {
    store.settings.setAppSetting('ui_preferences', JSON.stringify({ sessionTools: false }))
    const { shop, a1, a2 } = await setup()
    await rpc('prefs.set', { patch: { sessionTools: false } })
    expect((await act(a1.tools, 'sessions', 'find')).text).toContain(shortId(a2.id))
    expect((await act(a1.tools, 'sessions', 'read', { sessionId: a2.id })).isError).toBeFalsy()
    expect(mgr.tools.roleOf(a1.id)).toBe('session')
    expect(await rpc('assistant.tools', { sessionId: a1.id })).not.toEqual([])

    await rpc('agents.createSession', { projectId: shop.id, cwd: shop.path, tool: 'claude' })
    expect(adapter.lastOpts?.centraluTools?.role).toBe('session')
  })
})

/**
 * The Assistant — the app's one and only seat.
 *
 * The stage that put one per project (#13) was dropped (2026-09-01): once the seat directing
 * sessions inside a project became two (with the worktree manager, #69), there was one concept
 * too many, and promotion was never once used. What remains is two promises — there is one seat
 * (lazy-spawned), and its sight has no boundary.
 */
describe('the Assistant', () => {
  /**
   * #63 onboarding: opening the screen and creating the process are now separate. peek never
   * creates anything, and the card choice on the intro screen (configure) is read by the first
   * assistant() call.
   */
  it('peek does not create — it is born on the first question, with the tool chosen on the intro screen (#63)', async () => {
    // Just opening the screen creates nothing (lazy start).
    expect(mgr.assistantSlot.assistantPeek()).toBeNull()

    mgr.assistantSlot.configureAssistant('codex')
    const orc = await mgr.assistantSlot.assistant()
    expect(orc.tool).toBe('codex')
    // A codex assistant gets its tool wiring too — the same stdio bridge path #13 laid down.
    expect(codexAdapter.lastOpts?.centraluTools).toBeDefined()

    // Once born, peek gives back the same session — there is no second assistant.
    expect(mgr.assistantSlot.assistantPeek()?.id).toBe(orc.id)
  })

  it('sessions start — starts one in a project named by name, and refuses a start with no task', async () => {
    mailOn()
    const p = await addProject()
    const orc = await mgr.assistantSlot.assistant()
    const projName = ((await rpc('projects.list', {})) as { id: string; name: string }[]).find((x) => x.id === p.id)!.name

    const missing = await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'start', args: { project: projName } })
    expect(missing.isError).toBe(true)
    expect(missing.text).toMatch(/^Wrong arguments for sessions start/)

    const made = await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'start', args: { task: 'do the work', project: projName, name: 'New worker' } })
    expect(made.isError).toBeFalsy()
    expect(made.text).toMatch(/^Started "New worker" \(/)
    // W20 names the project as the person's sidebar does, not as the call wrote it
    expect(made.text).toContain(`) in ${projName}, as your child.`)
    const sessions = (await rpc('sessions.list', {})) as SessionInfo[]
    const worker = sessions.find((x) => x.name === 'New worker')
    expect(worker?.projectId).toBe(p.id)
    expect(worker?.kind).toBe('worker')
    expect(adapter.handleOf(worker!.id)!.sent).toEqual([expect.stringContaining('It needs your reply.')])
    expect(adapter.handleOf(worker!.id)!.sent[0]).toContain('> do the work')
  })

  it("sessions start in a project — the difficulty runs on the person's model for it, and code intelligence is off unless asked", async () => {
    mailOn()
    const p = await addProject()
    const orc = await mgr.assistantSlot.assistant()
    const projName = ((await rpc('projects.list', {})) as { id: string; name: string }[]).find((x) => x.id === p.id)!.name
    mgr.preferences.store.setUiPreferences({ agentModels: { claude: { heavy: { model: 'opus', effort: 'max' } } } })

    await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'start', args: { task: 'hard work', project: projName, difficulty: 'heavy' } })
    expect(adapter.lastOpts).toMatchObject({ model: 'opus', effort: 'max', noCodeIntelligence: true })
    await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'start', args: { task: 'typed work', project: projName, lsp: true } })
    expect(adapter.lastOpts?.noCodeIntelligence).toBeFalsy()
  })

  /**
   * There is no project boundary in its sight. This is a property that must remain after the
   * project stage was removed, and reintroducing a boundary would get caught here — the sessions module's
   * (#69) childrenOf is the only narrowing that exists.
   */
  it('listing and directing cross project boundaries', async () => {
    mailOn()
    const p1 = await addProject()
    const p2 = (await trustedProject(rpc, projectDir('cc-proj-'))) as { id: string }
    const here = (await rpc('agents.createSession', {
      projectId: p1.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const there = (await rpc('agents.createSession', {
      projectId: p2.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const orc = await mgr.assistantSlot.assistant()

    const list = await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'find' })
    expect(list.text).toContain(shortId(here.id))
    expect(list.text).toContain(shortId(there.id))

    const sent = await mgr.assistantSlot.runCentraluTool(orc.id, 'mail', { action: 'send', args: { to: there.id, text: 'give it a try', needsReply: false } })
    expect(sent.isError).toBeFalsy()
    expect(sent.text).toMatch(/^Sent /)
  })
})

/**
 * The Assistant's app knowledge and its reach into settings (#30).
 *
 * The guide is documentation baked into the build — reading docs/ at runtime would let any
 * session able to write to that folder alter the Assistant's knowledge (one step removed from
 * an AGENTS.md attack). Its reach into settings is limited to the performance set
 * (model and effort, through sessions model), and the permission preset is absent from its schema.
 */
describe("the Assistant's app guide and settings (#30)", () => {
  it('app guide — takes no args and gives the whole guide; an argument is answered with its usage', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const top = await mgr.assistantSlot.runCentraluTool(orc.id, 'app', { action: 'guide' })
    expect(top.text).toContain('# Centralu overview')
    expect(top.text).toContain('Approval')
    const bad = await mgr.assistantSlot.runCentraluTool(orc.id, 'app', { action: 'guide', args: { topic: 'approvals' } })
    expect(bad.isError).toBe(true)
  })

  /** `sessions model` as a session's agent calls it (#2749) */
  const setModel = (caller: string, args: Record<string, unknown>) => mgr.assistantSlot.runCentraluTool(caller, 'sessions', { action: 'model', args })
  const changes = (id: string) => events.filter((e) => e.type === 'settings_changed' && e.sessionId === id) as Extract<NormalizedEvent, { type: 'settings_changed' }>[]
  const remembered = (projectId: string) => store.projects.projectToolDefaults(projectId).claude

  it("sessions model — the Assistant's change is saved, told to the screen as its own, and remembered as the project's choice", async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const orc = await mgr.assistantSlot.assistant()

    const r = await setModel(orc.id, { sessionId: s.id, effort: 'high' })
    expect(r.isError).toBeFalsy()
    expect(mgr.table.listSessions().find((x) => x.id === s.id)?.effort).toBe('high')
    expect(changes(s.id)).toEqual([expect.objectContaining({ effort: 'high', by: 'assistant' })])
    expect(changes(s.id)[0]!.bySession).toBeUndefined()
    expect(remembered(p.id)).toMatchObject({ effort: 'high' })
  })

  it("sessions model — a session's change of its child and grandchild names it to the screen and is not the project's choice", async () => {
    const p = await addProject()
    const make = async (askedBy?: string) => (await mgr.starts.createSession({ projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask', ...(askedBy ? { askedBy } : {}) })).id
    const parent = await make()
    const child = await make(parent)
    const grandchild = await make(child)

    for (const target of [child, grandchild]) {
      const r = await setModel(parent, { sessionId: target, effort: 'low' })
      expect(r.isError, r.text).toBeFalsy()
      expect(mgr.table.listSessions().find((x) => x.id === target)?.effort).toBe('low')
      expect(changes(target)).toEqual([expect.objectContaining({ effort: 'low', bySession: parent })])
      expect(changes(target)[0]!.by).toBeUndefined()
    }
    expect(remembered(p.id)?.effort ?? null).not.toBe('low')
    // The child changes neither its parent nor itself
    expect(await setModel(child, { sessionId: parent, effort: 'high' })).toMatchObject({ isError: true })
    expect(await setModel(child, { sessionId: child, effort: 'high' })).toMatchObject({ isError: true })
    expect(changes(parent)).toEqual([])
    expect(changes(child)).toHaveLength(1)
  })

  it('sessions model — a session archived in the middle leaves its starter above its child', async () => {
    const p = await addProject()
    const make = async (askedBy?: string) => (await mgr.starts.createSession({ projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask', ...(askedBy ? { askedBy } : {}) })).id
    const parent = await make()
    const child = await make(parent)
    const grandchild = await make(child)
    const archived = await mgr.assistantSlot.runCentraluTool(parent, 'sessions', { action: 'archive', args: { sessionId: child } })
    expect(archived.isError, archived.text).toBeFalsy()
    expect(mgr.table.listSessions().some((x) => x.id === child)).toBe(false)

    const r = await setModel(parent, { sessionId: grandchild, effort: 'low' })
    expect(r.isError, r.text).toBeFalsy()
    expect(changes(grandchild)).toEqual([expect.objectContaining({ effort: 'low', bySession: parent })])
  })

  /*
   * sessions model does not interrupt a working session's turn: like the person's own path, applying it is deferred
   * until the turn ends (#164), as a restart would kill an in-progress turn (and miss waiting_approval).
   */
  it("sessions model — does not interrupt a working session's turn, and applies once it ends (#164)", async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask',
    })) as { id: string }
    const orc = await mgr.assistantSlot.assistant()
    const worker = adapter.handleOf(s.id)!
    worker.emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })

    const r = await setModel(orc.id, { sessionId: s.id, effort: 'low' })
    expect(r.isError).toBeFalsy()
    expect(r.text).toContain('the turn')
    expect(worker.disposed).toBe(false)
  })

  /*
   * The backdoor check for "cannot approve on someone's behalf": the permission preset is
   * **absent from the schema entirely**. If this were instead code that inspected and blocked a
   * field, this test would stay silent when that code was removed — pinning down that it cannot
   * even be expressed is what makes this break the moment someone adds it back "for convenience."
   */
  it('sessions model schema has no permission preset — blocking backdoor approval', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const help = (await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'help', args: { action: 'model' } })).text
    expect([...help.matchAll(/^ {2}- (\w+) \(/gm)].map((m) => m[1]).sort()).toEqual(['effort', 'model', 'sessionId'])
    expect(COMMANDS.map((c) => c.name)).not.toContain('update_session_settings')
  })
})

/**
 * Assistant skills (#71): they live in the DB, not a file (a worker can write files but
 * cannot write to the DB), a proposal only saves, approval loads it into the role prompt, and
 * deletion removes it immediately — "a skill you can only add and never remove is worse than
 * having none."
 */
describe('assistant skills — propose -> approve -> load into prompt (#71)', () => {
  /** A Centralu command, run by the Assistant through the bridge's door */
  const command = async (orcId: string, name: string, args: Record<string, unknown>) => mgr.assistantSlot.runCentraluTool(orcId, 'centralu', { action: name, args })

  it('only an approved skill is loaded into the role prompt, and deleting removes it immediately', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const skill = await command(orc.id, 'propose_skill', {
      name: 'weekly-report',
      content: 'Every Friday: go through the sessions and write a summary of the week.',
      why: 'a repeated request',
    })
    expect(skill.text).toMatch(/An approval card appeared on screen/)
    // Proposal stage — no effect yet.
    expect(mgr.assistantSlot.skillProposals().map((p) => p.name)).toEqual(['weekly-report'])
    expect(mgr.assistantSlot.assistantSkills()).toEqual([])
    expect(adapter.lastOpts?.systemPromptAppend ?? '').not.toContain('weekly-report')

    await mgr.assistantSlot.resolveSkillProposal('weekly-report', true)
    expect(mgr.assistantSlot.assistantSkills()).toEqual([
      { name: 'weekly-report', content: 'Every Friday: go through the sessions and write a summary of the week.' },
    ])
    // The restarted process's role prompt now carries the skill.
    expect(adapter.lastOpts?.systemPromptAppend).toContain('### weekly-report')
    expect(adapter.lastOpts?.systemPromptAppend).toContain('summary of the week')

    await mgr.assistantSlot.deleteAssistantSkill('weekly-report')
    expect(mgr.assistantSlot.assistantSkills()).toEqual([])
    expect(adapter.lastOpts?.systemPromptAppend ?? '').not.toContain('weekly-report')
  })

  it("an MCP server proposal lands as the person's card, and a command is not a tool by its own name (#512)", async () => {
    const orc = await mgr.assistantSlot.assistant()
    const server = await command(orc.id, 'propose_mcp_server', { name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp'] })
    expect(server.isError).toBeFalsy()
    expect(mgr.assistantSlot.mcpProposals()).toEqual([expect.objectContaining({ name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp'] })])
    expect(await mgr.assistantSlot.runCentraluTool(orc.id, 'propose_skill', { name: 'other', content: 'x' })).toEqual({
      text: 'No tool "propose_skill" in Centralu. The tools you have: mail, sessions, app, centralu.',
      isError: true,
    })
    expect(mgr.assistantSlot.skillProposals()).toEqual([])
  })

  it('refuses a command there is not, with the commands like it', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const outside = await command(orc.id, 'project_trus', { sessionId: orc.id })
    expect(outside).toMatchObject({ isError: true })
    expect(outside.text).toMatch(/^No command "project_trus"\. 1 command matches:\n- set_project_trust \{project, trusted\}: /)
  })

  /*
   * #703: a screen re-reads the proposal lists on this event, so it goes out when a list changes (and the unit test in
   * assistant-proposals.test.ts holds that it goes out after the save), or a card stays invisible.
   */
  it('broadcasts assistant_proposals_changed after each saved change to a proposal list', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const changed = () => events.filter((e) => e.type === 'assistant_proposals_changed').length
    const before = changed()

    await command(orc.id, 'propose_skill', { name: 'notify-skill', content: 'procedure' })
    expect(changed()).toBe(before + 1)

    await mgr.assistantSlot.resolveSkillProposal('notify-skill', false)
    expect(changed()).toBe(before + 2)
    // A refused proposal saved nothing, so it announces nothing
    await command(orc.id, 'propose_skill', { name: 'empty-skill', content: '   ' })
    expect(changed()).toBe(before + 2)
  })

  it('enforces the budget — content over 2,000 characters and a name already in use are refused at proposal time', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const long = await command(orc.id, 'propose_skill', {
      name: 'too-long',
      content: 'x'.repeat(2_001),
    })
    expect(long.isError).toBe(true)

    await command(orc.id, 'propose_skill', { name: 'dup-skill', content: 'procedure' })
    await mgr.assistantSlot.resolveSkillProposal('dup-skill', true)
    const again = await command(orc.id, 'propose_skill', { name: 'dup-skill', content: 'a different procedure' })
    expect(again.isError).toBe(true)
    expect(mgr.assistantSlot.assistantSkills().find((s) => s.name === 'dup-skill')?.content).toBe('procedure')
  })
})

/**
 * The control app is gone (#372). What it left behind must stay harmless: a session that still
 * calls one of its tools is refused rather than crashing, nothing offers those tools any more, a
 * window of an older build that still calls its methods gets the host's unknown-method answer, and
 * its stored rows are neither read nor deleted (expand/contract — an older build may still open the
 * same store).
 */
describe('after the control app was removed (#372)', () => {
  const RETIRED = ['control_notify', 'control_create_task', 'board_read', 'board_update', 'control_task_done']

  it('no role is offered its tools, and an in-flight call to one is refused', async () => {
    for (const role of ['assistant', 'session'] as const) {
      expect(servedTools(role).map((t) => t.name).filter((n) => RETIRED.includes(n))).toEqual([])
    }
    const orc = await mgr.assistantSlot.assistant()
    const r = await mgr.assistantSlot.runCentraluTool(orc.id, 'control_notify', { text: 'x' })
    expect(r).toEqual({ text: 'No tool "control_notify" in Centralu. The tools you have: mail, sessions, app, centralu.', isError: true })
  })

  /*
   * A window from v0.1.0-beta.10 or before reads and writes the rail's document and flag through these. Every such
   * caller catches a failed call (the rail's read is silent, a toggle shows the message), so the answer is the host's
   * unknown-method error, not a reply shaped like the old one (docs/protocol.md §3.2).
   */
  it.each([
    ['apps.state', { appId: 'control' }],
    ['apps.setState', { appId: 'control', doc: { notifies: [] } }],
    ['apps.setEnabled', { appId: 'control', enabled: false }],
    ['agents.createCoordinator', { name: 'x', memberSessionIds: ['s1'], roleAppend: 'r', tool: 'claude' }],
  ] as const)('an older window calling the retired %s gets an unknown-method error and changes nothing', async (method, params) => {
    const doc = JSON.stringify({ notifies: [], watches: [{ id: 'w1', pattern: 'git commit' }], tasks: [] })
    store.settings.setAppSetting('app:control:doc', doc)
    store.settings.setAppSetting('app:control:enabled', '1')
    const before = store.sessions.listSessions().length

    const err = (await rpc(method, params).then(
      () => null,
      (e: unknown) => e,
    )) as (Error & { code?: string }) | null
    expect(err?.message).toBe(`Unknown method: ${method}. This Centralu host does not have it; the window may be from another build.`)
    expect(err?.code).toBe('internal')

    expect(store.settings.appSetting('app:control:doc')).toBe(doc)
    expect(store.settings.appSetting('app:control:enabled')).toBe('1')
    expect(store.sessions.listSessions().length).toBe(before)
  })

  it('its stored rows are left in place across a restart, for an older build that may still read them', async () => {
    const doc = JSON.stringify({ notifies: [{ id: 'n1', text: 'done' }] })
    store.settings.setAppSetting('app:control:doc', doc)
    testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), () => {})
    expect(store.settings.appSetting('app:control:doc')).toBe(doc)
  })
})

/**
 * A coordinator session (#80/#81): nothing creates one since the control app went (#372); the ones older builds made
 * (a task's foreman) are still in people's stores and must keep working when opened. Its clipped sight went with the
 * tool profiles: it is an ordinary session to the role table. Each case
 * plants one the way an older build left it, opens the store with a fresh host, and wakes it.
 */
describe('coordinator sessions an older build left — an ordinary session now (#80/#81, #372)', () => {
  async function oldCoordinator(o: { name: string; memberSessionIds: string[]; roleAppend: string; appId?: string }): Promise<SessionInfo> {
    // With the conversation id it had: the fake tool hands every new conversation the same one, so a coordinator
    // woken without one would take its members' and they could not be woken beside it
    const id = plantOldCoordinator(store, { ...o, tool: 'claude', externalId: 'ext-old-coordinator' })
    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter], ['codex', codexAdapter]])
    mgr = testHost(store, adapters, (e) => events.push(e))
    rpc = createRpcHandler(mgr, adapters)
    await rpc('agents.resumeSession', { sessionId: id })
    return mgr.table.listSessions().find((s) => s.id === id)!
  }

  it('wakes with the session role, and no Centralu commands', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const b = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo

    const c = await oldCoordinator({ name: 'Coordinator', memberSessionIds: [a.id, b.id], roleAppend: 'Role text: filter what comes in' })
    expect(c.kind).toBe('coordinator')
    expect(c.scopeSessionIds).toEqual([a.id, b.id])
    expect(adapter.lastOpts?.centraluTools?.role).toBe('session')
    expect(mgr.tools.roleOf(c.id)).toBe('session')
    expect((await mgr.assistantSlot.runCentraluTool(c.id, 'centralu', { action: 'list_projects' })).text).toMatch(/^No tool "centralu" in Centralu/)
  })

  it('a directive and attachment the Assistant sends to a coordinator session arrive intact in the adapter turn', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const c = await oldCoordinator({ name: 'Coordinator', memberSessionIds: [a.id], roleAppend: 'Role text' })
    const orc = await mgr.assistantSlot.assistant()
    expect(mgr.tools.roleOf(orc.id)).toBe('assistant')
    const handle = adapter.handleOf(c.id)!

    const directive = 'COORDINATOR_DIRECTIVE\nKeep the member order unchanged.'
    const attachments: Attachment[] = [
      { kind: 'file', path: 'docs/coordinator.md', name: 'coordinator.md' },
      { kind: 'file', path: 'docs/member notes.md', name: 'member notes.md' },
    ]
    await mgr.inputs.send(c.id, directive, attachments, { sessionId: orc.id, name: 'Assistant' })

    expect(handle.sent.at(-1)).toBe(`${directive}\n\n@docs/coordinator.md\n@docs/member notes.md`)
  })

  /** A second host over the same store, as the worktree tests start one */
  const boot = () =>
    testHost(store, new Map<ToolName, AgentAdapter>([['claude', adapter]]), (e) => events.push(e))

  it('a directive and attachment the Assistant sends to an ordinary session arrive intact in the adapter turn', async () => {
    const p = await addProject()
    store.sessions.upsertSession(wtRow('worker', p.id, { worktree: null }))
    const m2 = boot()
    const orc = await m2.assistantSlot.assistant()
    expect(m2.tools.roleOf('worker')).toBe('session')

    const directive = 'REVIEW_DIRECTIVE\nKeep the review order unchanged.'
    await m2.inputs.send('worker', directive, undefined, { sessionId: orc.id, name: 'Assistant' })
    const handle = adapter.handleOf('worker')!
    expect(handle.sent.at(-1)).toBe(directive)
    handle.finishTurn()

    const attachments: Attachment[] = [
      { kind: 'file', path: 'docs/review.md', name: 'review.md' },
      { kind: 'file', path: 'docs/review notes.md', name: 'review notes.md' },
    ]
    await m2.inputs.send('worker', directive, attachments, { sessionId: orc.id, name: 'Assistant' })

    expect(handle.sent.at(-1)).toBe(`${directive}\n\n@docs/review.md\n@docs/review notes.md`)
  })

  it('a message whose words reach the agent framed (a script’s) hands it none of its attachments', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    await mgr.inputs.send(a.id, 'Run the export', [{ kind: 'file', path: 'docs/plan.md', name: 'plan.md' }], undefined, false, { credential: 'ci runner' })
    const sent = adapter.handleOf(a.id)!.sent.at(-1)!
    expect(sent).toContain('Run the export')
    expect(sent).not.toContain('@docs/plan.md')
  })

  it('survives a restart — kind is derived from sight relationships, and it wakes with the session role', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const c = await oldCoordinator({ name: 'Surviving coordinator', memberSessionIds: [a.id], roleAppend: 'Pinned role' })

    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    const restarted = testHost(store, adapters, () => {})
    const row = restarted.table.listSessions().find((x) => x.id === c.id)!
    expect(row.kind).toBe('coordinator') // Derived from sight relationships, not a marker column (a lesson from #13).
    expect(row.scopeSessionIds).toEqual([a.id])
    expect(row.name).toBe('Surviving coordinator')

    // Assigned via a union cast — a bare null assignment would have TS narrow later reads to null (it does
    // not know resume fills it back in).
    adapter.lastOpts = null as CreateSessionOpts | null
    await createRpcHandler(restarted, adapters)('agents.resumeSession', { sessionId: c.id })
    expect(adapter.lastOpts?.centraluTools?.role).toBe('session')
  })

  it('a foreman the removed control app stood up loads as an ordinary coordinator (#372)', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const c = await oldCoordinator({
      name: 'Old task', memberSessionIds: [a.id], roleAppend: 'You are the foreman of the task', appId: 'control',
    })

    expect(c).toMatchObject({ kind: 'coordinator', appId: 'control', scopeSessionIds: [a.id], projectId: null })
    expect(mgr.tools.roleOf(c.id)).toBe('session')
    const list = await mgr.assistantSlot.runCentraluTool(c.id, 'sessions', { action: 'find' })
    expect(list.text).toContain(shortId(a.id))
  })

  it('goes to the session archive like any other session', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const c = await oldCoordinator({ name: 'Old task', memberSessionIds: [a.id], roleAppend: 'Role text', appId: 'control' })

    await rpc('agents.deleteSession', { sessionId: c.id })
    expect(mgr.table.listSessions().some((s) => s.id === c.id)).toBe(false)
    expect(store.trash.trashedSession(c.id)?.session).toMatchObject({ kind: 'coordinator', scopeSessionIds: [a.id] })
  })
})

answersGolden(() => mgr, './manager-assistant.answers.golden.txt')
