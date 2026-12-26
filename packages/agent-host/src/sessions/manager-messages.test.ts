import { beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import type { NormalizedEvent, SessionInfo, StoredMessage } from '@cc/protocol'
import { inInbox, NormalizedEvent as NormalizedEventSchema } from '@cc/protocol'
import { INTERRUPTED_BY_TOOL } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { storedRows } from '../dev-services/stored-rows.test-helpers.js'
import type { TestHost } from '../test-host.js'
import { normalizeNotification } from '../adapters/codex/normalize.js'
import { createRpcHandler } from '../rpc.js'
import { FakeAdapter, managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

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

describe('approvals, read state, and messages', () => {
  it('an approval response is delivered to the adapter', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.respondApproval', { sessionId: s.id, requestId: 'r1', decision: 'allow' })
    expect(adapter.last!.approvals).toEqual([{ requestId: 'r1', decision: 'allow' }])
  })

  it('answering a vanished approval reports it and clears the card from the screen', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    adapter.last!.dropApprovals()

    await expect(
      rpc('agents.respondApproval', { sessionId: s.id, requestId: 'r-stale', decision: 'allow' }),
    ).rejects.toMatchObject({ code: 'approval_gone' })

    expect(events).toContainEqual(
      expect.objectContaining({ type: 'approval_resolved', sessionId: s.id, requestId: 'r-stale' }),
    )
  })

  it('a second response to an approval that already landed leaves it alone silently instead of broadcasting a denial', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.respondApproval', { sessionId: s.id, requestId: 'r1', decision: 'allow' })
    adapter.last!.dropApprovals()
    await rpc('agents.respondApproval', { sessionId: s.id, requestId: 'r1', decision: 'allow' })

    const resolved = events.filter((e) => e.type === 'approval_resolved' && e.requestId === 'r1')
    expect(resolved).toEqual([expect.objectContaining({ decision: 'allow' })])
    await expect(
      rpc('agents.respondApproval', { sessionId: s.id, requestId: 'r2', decision: 'allow' }),
    ).rejects.toMatchObject({ code: 'approval_gone' })
  })

  it("a vanished approval does not leave behind an 'always allow' rule", async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    adapter.last!.dropApprovals()

    await expect(
      rpc('agents.respondApproval', { sessionId: s.id, requestId: 'r1', decision: 'always', matcher: 'git push' }),
    ).rejects.toMatchObject({ code: 'approval_gone' })

    expect(await rpc('approvals.rules', {})).toEqual([])
  })

  it('events recorded with a seq attached do not lose it after passing through the schema, for every kind', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: s.id, text: 'hi' })
    const h = adapter.last!
    const raw = (e: Record<string, unknown>) =>
      (h as unknown as { emit: (e: NormalizedEvent) => void }).emit({ sessionId: s.id, ...e } as NormalizedEvent)
    raw({ type: 'reasoning_delta', text: 'thinking' })
    h.emitToolCall('Bash', 'ls')
    raw({ type: 'tool_result', callId: 'c-2', ok: true, summary: 'ok' })
    h.emitApproval('r-seq')
    raw({ type: 'approval_resolved', requestId: 'r-seq', decision: 'allow' })
    raw({ type: 'compaction', failed: false })
    raw({ type: 'conversation_reset', trigger: 'clear' })
    raw({ type: 'notice', level: 'warning', text: 'heads up' })
    raw({ type: 'app_view', callId: 'c-2', appId: 'notes', projectId: null, tool: 'home', phase: 'open' })
    h.emitError('400 bad request')

    const stamped = events.filter((e) => typeof (e as { seq?: unknown }).seq === 'number')
    const kinds = new Set(stamped.map((e) => e.type))
    for (const k of ['user_message', 'message_delta', 'reasoning_delta', 'tool_call', 'tool_result', 'approval_request', 'approval_resolved', 'compaction', 'conversation_reset', 'notice', 'app_view', 'error']) {
      expect(kinds, k).toContain(k)
    }
    for (const e of stamped) {
      const parsed = NormalizedEventSchema.parse(e) as { seq?: number }
      expect(parsed.seq, e.type).toBe((e as { seq: number }).seq)
    }
  })

  it('keeps nothing per session for a turn that ended or a session deleted mid-turn (#392)', async () => {
    const internals = { pendingCommits: mgr.events['pendingCommits'], restartPolicy: mgr.restartPolicy }
    const p = await addProject()
    const ended = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: ended.id, text: 'commit it' })
    adapter.last!.emitToolCall('Bash', 'git commit -m "wip"')
    expect([...internals.pendingCommits.values()]).toEqual([ended.id])
    adapter.last!.finishTurn()
    expect(internals.pendingCommits.size).toBe(0)

    const gone = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: gone.id, text: 'commit it' })
    adapter.last!.emitToolCall('Bash', 'git commit -m "wip"')
    internals.restartPolicy.restartAfterTurn.add(gone.id)
    await rpc('agents.deleteSession', { sessionId: gone.id })
    expect(internals.pendingCommits.size).toBe(0)
    expect(internals.restartPolicy.restartAfterTurn.has(gone.id)).toBe(false)
  })

  it('messages are persisted and reloaded', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: s.id, text: 'First message' })
    const msgs = (await rpc('messages.load', { sessionId: s.id, limit: 100 })) as { role: string }[]
    expect(msgs.length).toBeGreaterThanOrEqual(2)
    expect(msgs[0]!.role).toBe('user')
  })

  it('messages.load with a role answers only that role, so a window can pin a question a page above it (#2792)', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await rpc('agents.send', { sessionId: s.id, text: 'First message' })
    const all = (await rpc('messages.load', { sessionId: s.id, limit: 100 })) as { role: string; seq: number }[]
    const last = all.at(-1)!
    expect(last.role).not.toBe('user')
    const before = last.seq + 1
    expect(((await rpc('messages.load', { sessionId: s.id, limit: 1, beforeSeq: before })) as { role: string }[]).map((m) => m.role)).toEqual([last.role])
    const asked = (await rpc('messages.load', { sessionId: s.id, limit: 1, beforeSeq: before, role: 'user' })) as { role: string; payload: { text?: string } }[]
    expect(asked.map((m) => [m.role, m.payload.text])).toEqual([['user', 'First message']])
  })
})

describe('the path of a touched file (#185)', () => {
  it('converts paths inside the project to relative, and drops the ones outside', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    events.length = 0
    adapter.handleOf(s.id)!.emitTouched([
      join(p.path, 'src', 'a.ts'),
      'src/b.ts',
      join(p.path, '..', 'elsewhere.ts'),
      '/etc/hosts',
    ])
    expect(events.find((e) => e.type === 'files_touched')).toMatchObject({ paths: ['src/a.ts', 'src/b.ts'] })
  })

  it('reads a path through a link to the project the same as the project (#428)', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const real = realpathSync.native(p.path)
    const other = real === p.path ? tmpdir() : real
    events.length = 0
    adapter.handleOf(s.id)!.emitTouched([join(other, 'src', 'c.ts'), join(other, '..', 'elsewhere.ts')])
    expect(events.find((e) => e.type === 'files_touched')).toMatchObject({ paths: ['src/c.ts'] })
  })
})

describe('a streaming message is stored as a single row (#66)', () => {
  const openSession = async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    return { s, h: adapter.handleOf(s.id)! }
  }

  it('multiple chunks become one row, and a trailing empty chunk creates no row', async () => {
    const { s, h } = await openSession()
    for (const part of ['한 ', '번에 ', '뽑게 ', '하면 ', '됩니다.']) h.emitDelta(part)
    h.emitDelta('')
    h.finishTurn()
    await new Promise((r) => setTimeout(r, 0))

    const rows = store.messages.loadMessages(s.id, 50)
    const texts = rows.filter((r) => r.kind === 'text').map((r) => (r.payload as { text?: string }).text)
    expect(texts).toEqual(['한 번에 뽑게 하면 됩니다.'])
  })

  it('a phrase spanning a chunk boundary is searchable once the turn closes', async () => {
    const { h } = await openSession()
    h.emitDelta('한 번에 뽑')
    h.emitDelta('게 하면 됩니다.')
    h.finishTurn()
    await new Promise((r) => setTimeout(r, 0))

    expect((await store.messages.searchMessages('뽑게 하면')).length).toBe(1)
  })

  it('a tool call is a message boundary — before and after become separate rows', async () => {
    const { s, h } = await openSession()
    h.emitDelta('먼저 살펴보고')
    h.emitToolCall('Bash', 'ls')
    h.emitDelta('결과는 이렇습니다')
    h.finishTurn()
    await new Promise((r) => setTimeout(r, 0))

    const rows = store.messages.loadMessages(s.id, 50)
    expect(rows.map((r) => r.kind)).toEqual(['text', 'tool_call', 'text'])
    expect((await store.messages.searchMessages('먼저 살펴보고')).length).toBe(1)
  })

  it("a person's message (send) is a boundary too — continuing after an interrupt does not attach to the open row", async () => {
    const { s, h } = await openSession()
    h.emitDelta('what it was saying')
    await new Promise((r) => setTimeout(r, 0))
    await mgr.inputs.send(s.id, 'stop, do this first')
    h.emitDelta('new answer')
    h.finishTurn()
    await new Promise((r) => setTimeout(r, 0))

    const texts = store.messages.loadMessages(s.id, 50).map((r) => (r.payload as { text?: string }).text)
    expect(texts).toEqual(['what it was saying', 'stop, do this first', 'echo:stop, do this firstnew answer'])
  })

  const MSG_NOW = 'msg_0c76dd52d2509a27016abfe6b25b1887d0b926d25d4c05f25f'
  const MSG_AGAIN = 'msg_0c76dd52d2509a27016abfe6babe3487d0b8234e8e9d0b4d7b'
  const MSG_DONE = 'msg_0c76dd52d2509a27016abfe6bc240887d0bcd7538c709efc59'
  const EXEC = 'exec-c74246f4-0d0f-4622-be80-ae917d5abbcf'
  const command = { type: 'commandExecution', id: EXEC, command: "/bin/zsh -lc 'sleep 12 && echo finished'" }
  const reasoning = (id: string) => [
    { method: 'item/started', params: { item: { type: 'reasoning', id, summary: [] } } },
    { method: 'item/completed', params: { item: { type: 'reasoning', id, summary: [] } } },
  ]
  const message = (id: string, phase: string, chunks: string[]) => [
    { method: 'item/started', params: { item: { type: 'agentMessage', id, text: '', phase } } },
    ...chunks.map((delta) => ({ method: 'item/agentMessage/delta', params: { itemId: id, delta } })),
    { method: 'item/completed', params: { item: { type: 'agentMessage', id, text: chunks.join(''), phase } } },
  ]
  const MEASURED_POLL = [
    { method: 'item/started', params: { item: { ...command, status: 'inProgress', aggregatedOutput: null, exitCode: null } } },
    ...reasoning('rs_0c76dd52d2509a27016abfe6b224d887d0b808153aa50eb4ec'),
    ...message(MSG_NOW, 'commentary', ['It', ' is', ' still', ' running', ';', ' I', '’m', ' polling', ' it', ' now', '.']),
    { method: 'item/commandExecution/terminalInteraction', params: { itemId: EXEC, processId: '86732', stdin: '' } },
    ...reasoning('rs_0c76dd52d2509a27016abfe6ba5f4c87d09b5ffa33363b3f4e'),
    ...message(MSG_AGAIN, 'commentary', ['It', ' is', ' still', ' running', ';', ' I', '’m', ' polling', ' it', ' again', '.']),
    { method: 'item/commandExecution/outputDelta', params: { itemId: EXEC, delta: 'finished\n' } },
    { method: 'item/completed', params: { item: { ...command, status: 'completed', aggregatedOutput: 'finished\n', exitCode: 0 } } },
    ...message(MSG_DONE, 'final_answer', ['done']),
    { method: 'turn/completed', params: { turn: { id: '01a0fd9c-f6bc-77c0-a085-d1306fecfce2', status: 'completed', error: null } } },
  ]

  it('two codex messages with nothing recorded between them are two rows, live and reopened (#212, measured frames)', async () => {
    const { s, h } = await openSession()
    for (const frame of MEASURED_POLL) for (const e of normalizeNotification(s.id, frame)) h.emitEvent(e)
    await new Promise((r) => setTimeout(r, 0))

    const rows = store.messages.loadMessages(s.id, 50)
    expect(rows.map((r) => [r.kind, (r.payload as { text?: string }).text])).toEqual([
      ['tool_call', undefined],
      ['text', 'It is still running; I’m polling it now.'],
      ['text', 'It is still running; I’m polling it again.'],
      ['tool_result', undefined],
      ['text', 'done'],
    ])
    const liveSeqs = (id: string) =>
      new Set(events.filter((e) => e.type === 'message_delta' && e.messageId === id && e.text).map((e) => (e as { seq?: number }).seq))
    expect([...liveSeqs(MSG_NOW)]).toEqual([rows[1]!.seq])
    expect([...liveSeqs(MSG_AGAIN)]).toEqual([rows[2]!.seq])
  })

  it('chunks that name no message still grow the open row (#212 leaves other tools as they were)', async () => {
    const { s, h } = await openSession()
    h.emitEvent({ type: 'message_delta', sessionId: s.id, role: 'assistant', text: 'one ', messageId: 'm1' })
    h.emitDelta('row')
    h.finishTurn()
    await new Promise((r) => setTimeout(r, 0))

    expect(store.messages.loadMessages(s.id, 50).map((r) => (r.payload as { text?: string }).text)).toEqual(['one row'])
  })

  it('a reasoning row never starts with a blank line, and a heading stays apart from the one before it', async () => {
    const { s, h } = await openSession()
    h.emitEvent({ type: 'reasoning_delta', sessionId: s.id, text: '**One**' })
    h.emitEvent({ type: 'reasoning_delta', sessionId: s.id, text: '\n\n**Two**' })
    h.emitDelta('an answer in between')
    h.emitEvent({ type: 'reasoning_delta', sessionId: s.id, text: '\n\n**Three**' })
    h.finishTurn()
    await new Promise((r) => setTimeout(r, 0))

    const rows = store.messages.loadMessages(s.id, 50).filter((r) => r.kind === 'reasoning').map((r) => (r.payload as { text?: string }).text)
    expect(rows).toEqual(['**One**\n\n**Two**', '**Three**'])
  })

  it("a script's message with attachments is refused whole: a sleeping session stays asleep, and nothing is stored or shown; the person's own keep theirs", async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    await mgr.processes.sleepSession(s.id)
    adapter.last = null
    const script = { client: 2, rights: 'limited' as const, label: 'ci runner' }
    const message = { sessionId: s.id, text: 'Run the export', attachments: [{ kind: 'file', path: 'docs/plan.md', name: 'plan.md' }] }
    const before = { rows: storedRows(store, s.id), events: events.length }

    await expect(rpc('agents.send', message, script)).rejects.toMatchObject({
      code: 'refused',
      message: "A script's attachments do not reach the agent. Put the file's path in the text instead.",
    })
    expect({ rows: storedRows(store, s.id), events: events.length }).toEqual(before)
    expect(adapter.last).toBeNull()

    await rpc('agents.send', { ...message, attachments: [] }, script)
    expect(adapter.handleOf(s.id)!.sent.at(-1)).toContain('Run the export')
    const person = { client: 1, rights: 'full' as const, window: true as const }
    await rpc('agents.send', message, person)
    expect(adapter.handleOf(s.id)!.sent.at(-1)).toBe('Run the export\n\n@docs/plan.md')
  })

  it('an attachment is stored as a path in the payload, and loadMessages re-reads the image bytes from the session’s attachments folder', async () => {
    const { s } = await openSession()
    const bytes = Buffer.from('PNG bytes')
    const shot = await mgr.record.saveAttachment(s.id, 'shot.png', 'image/png', bytes.toString('base64'))
    const folder = dirname(shot.path)
    const elsewhere = mkdtempSync(join(tmpdir(), 'cc-att-'))
    writeFileSync(join(elsewhere, 'other.png'), bytes)
    symlinkSync(join(elsewhere, 'other.png'), join(folder, 'linked.png'), 'file')
    const other = await mgr.record.saveAttachment(randomUUID(), 'other.png', 'image/png', bytes.toString('base64'))
    const without = [
      join(folder, 'gone.png'),
      join(elsewhere, 'other.png'),
      `${folder}${sep}..${sep}${relative(dirname(folder), other.path)}`,
      other.path,
      join(folder, 'linked.png'),
      folder,
      '',
    ]
    await mgr.inputs.send(s.id, 'take a look at this screen', [
      shot,
      ...without.map((path) => ({ kind: 'image' as const, path, name: 'other.png', mime: 'image/png', bytes: 9 })),
    ])

    const images = (rows: StoredMessage[]) => (rows.find((r) => r.role === 'user')!.payload as { attachments: { data?: string }[] }).attachments.map((a) => a.data)
    expect(images(store.messages.loadMessages(s.id, 50))).toEqual([undefined, ...without.map(() => undefined)])
    expect(images(await mgr.record.loadMessages(s.id, 50))).toEqual([bytes.toString('base64'), ...without.map(() => undefined)])
    rmSync(elsewhere, { recursive: true, force: true })
  })

  it('an image the agent viewed is a stored row with its own copy of the bytes, and one it could not read is a row with the reason (#1464)', async () => {
    const { s, h } = await openSession()
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGP8z8Dwn4EIwESMolGFtFEIAJ2yAhH+Iz4jAAAAAElFTkSuQmCC'
    h.emitEvent({ type: 'message_image', sessionId: s.id, mime: 'image/png', data: PNG, path: '/elsewhere/shot.png' })
    h.emitEvent({ type: 'message_image', sessionId: s.id, mime: '', data: '', path: '/elsewhere/gone.png', note: 'the file is gone' })
    const stored = () => store.messages.loadMessages(s.id, 50).filter((r) => r.kind === 'image').map((r) => r.payload as { data?: string; path?: string; name?: string; note?: string })

    await vi.waitFor(() => expect(stored()[0]?.path).not.toBe('/elsewhere/shot.png'))
    const [viewed, unread] = stored()
    expect(viewed).toMatchObject({ data: '', name: '/elsewhere/shot.png', path: expect.stringMatching(/attachments.*\.png$/) })
    expect(unread).toMatchObject({ data: '', path: '/elsewhere/gone.png', name: '/elsewhere/gone.png', note: 'the file is gone' })

    const served = (await mgr.record.loadMessages(s.id, 50)).filter((r) => r.kind === 'image').map((r) => r.payload as { data?: string; note?: string })
    expect(served[0]?.data).toBe(PNG)
    expect(served[1]).toMatchObject({ data: '', note: 'the file is gone' })
  })
})

describe('a tool call is kept whole in the store and leaves it only as its card (#221, #73)', () => {
  const INPUT_SECRET = 'INPUT_SECRET_7f3a'
  const OUTPUT_SECRET = 'OUTPUT_SECRET_91c2'
  const output = `${'a line of build log\n'.repeat(40)}token=${OUTPUT_SECRET}`
  const input = { command: 'npm run build', description: `build it (${INPUT_SECRET})` }

  const setup = async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    await rpc('agents.send', { sessionId: a.id, text: 'build the package' })
    adapter.handleOf(a.id)!.emitToolRecord('c-build', 'npm run build', input, output)
    await new Promise((r) => setTimeout(r, 0))
    return { p, a }
  }
  const leaks = (value: unknown) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return [INPUT_SECRET, OUTPUT_SECRET].filter((s) => text.includes(s))
  }

  it('the store keeps it, and the UI gets the card: neither the live broadcast nor a history page carries it', async () => {
    const { a } = await setup()
    const full = storedRows(store, a.id).filter((r) => r.kind === 'tool_call' || r.kind === 'tool_result')
    expect(full.map((r) => r.payload)).toMatchObject([{ input }, { output }])

    const sent = events.filter((e) => e.type === 'tool_call' || e.type === 'tool_result')
    expect(sent.map((e) => e.type)).toEqual(['tool_call', 'tool_result'])
    expect(sent[1]).toMatchObject({ summary: output.slice(0, 300), seq: expect.any(Number) })
    expect(leaks(sent)).toEqual([])
    expect(leaks(await rpc('messages.load', { sessionId: a.id, limit: 50 }))).toEqual([])

    await rpc('agents.deleteSession', { sessionId: a.id })
    expect(leaks(await rpc('trash.read', { sessionId: a.id }))).toEqual([])
  })

  it('another session never reads it: sessions read and find, search, the handoff record, the memory', async () => {
    const { a } = await setup()
    expect(leaks(store.messages.loadMessages(a.id, 50))).toEqual([])
    expect(leaks(store.messages.loadMessagesFrom(a.id, 0, 50))).toEqual([])

    const orc = await mgr.assistantSlot.assistant()
    const tools = adapter.lastCentraluTools!
    for (const read of [await tools.run('sessions', { action: 'read', args: { sessionId: a.id } }), await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'read', args: { sessionId: a.id } })]) {
      expect(read.isError).toBeFalsy()
      expect(read.text).toContain('npm run build')
      expect(leaks(read.text)).toEqual([])
    }
    for (const q of [INPUT_SECRET, OUTPUT_SECRET]) {
      expect((await tools.run('sessions', { action: 'find', args: { words: q } })).text).toContain('Nothing in past conversations matches.')
      expect(await rpc('messages.search', { query: q })).toEqual([])
    }
    expect(await rpc('messages.search', { query: 'npm run build' })).toEqual([])
    const listed = await tools.run('sessions', { action: 'find' })
    expect(listed.text).toContain(a.id.slice(0, 8))
    expect(leaks(listed.text)).toEqual([])

    const record = await mgr.handoffs.handoffNotes.exportHandoffRecord(a.id, 'codex')
    expect(record.text).toContain('npm run build')
    expect(leaks(record.text)).toEqual([])
    expect(leaks(readFileSync(record.path, 'utf8'))).toEqual([])

    adapter.handleOf(orc.id)!.emitToolRecord('c-orc', 'npm run build', input, output)
    await mgr.processes.switchTool(orc.id, 'codex')
    await mgr.processes.resumeSession(orc.id)
    expect(leaks(codexAdapter.lastOpts?.systemPromptAppend ?? '')).toEqual([])
  })
})

describe("a subagent's steps are kept under its launch card and read by nothing else (#222, #73)", () => {
  const AGENT = 'toolu_agent_launch'
  const INPUT_SECRET = 'SUB_INPUT_SECRET_5d1e'
  const OUTPUT_SECRET = 'SUB_OUTPUT_SECRET_0b77'
  const WORDS = 'SUBAGENT_WORDS_e48c'
  const THOUGHT = 'SUBAGENT_THOUGHT_a9f0'
  const output = `${'a line of grep output\n'.repeat(40)}token=${OUTPUT_SECRET}`

  const step = (sessionId: string, s: Record<string, unknown>): NormalizedEvent =>
    ({ type: 'subagent_event', sessionId, parentCallId: AGENT, step: { sessionId, ...s } }) as NormalizedEvent
  const subagentWork = (sessionId: string): NormalizedEvent[] => [
    step(sessionId, { type: 'reasoning_delta', text: `first ${THOUGHT}` }),
    step(sessionId, { type: 'tool_call', callId: 'toolu_sub', summary: { tool: 'Grep', title: 'Grep: boundaries', paths: [] }, input: { pattern: INPUT_SECRET } }),
    step(sessionId, { type: 'tool_result', callId: 'toolu_sub', ok: true, summary: output.slice(0, 300), output }),
    step(sessionId, { type: 'message_delta', role: 'assistant', text: `The boundaries test holds. ${WORDS}` }),
  ]

  const setup = async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    await rpc('agents.send', { sessionId: a.id, text: 'look into the boundaries test' })
    const h = adapter.handleOf(a.id)!
    h.emitEvent({ type: 'tool_call', sessionId: a.id, callId: AGENT, summary: { tool: 'Agent', title: 'Research the boundaries', paths: [] } })
    h.emitDelta('While it works, ')
    const lastSeq = () => store.sessions.listSessions().find((s) => s.id === a.id)!.lastSeq
    const before = lastSeq()
    for (const e of subagentWork(a.id)) h.emitEvent(e)
    h.emitDelta('here is what I know.')
    h.finishTurn()
    await new Promise((r) => setTimeout(r, 0))
    return { p, a, h, before, lastSeq }
  }
  const leaks = (value: unknown, secrets = [INPUT_SECRET, OUTPUT_SECRET, WORDS, THOUGHT]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    return secrets.filter((s) => text.includes(s))
  }

  it('the store keeps every step whole under the launch call, numbered within that launch', async () => {
    const { a } = await setup()
    const full = storedRows(store, a.id, AGENT)
    expect(full.map((r) => [r.seq, r.role, r.kind])).toEqual([
      [1, 'assistant', 'reasoning'],
      [2, 'system', 'tool_call'],
      [3, 'system', 'tool_result'],
      [4, 'assistant', 'text'],
    ])
    expect(full.map((r) => r.payload)).toMatchObject([{}, { input: { pattern: INPUT_SECRET } }, { output }, {}])
    expect(store.messages.loadSubagentMessages(a.id, 'toolu_other')).toEqual([])
  })

  it('the conversation is the parent\'s alone: no row, no seq, and the parent\'s paragraph is not split', async () => {
    const { a, before, lastSeq } = await setup()
    const rows = storedRows(store, a.id)
    expect(leaks(rows)).toEqual([])
    expect(rows.map((r) => `${r.role}:${r.kind}`)).toEqual(['user:text', 'assistant:text', 'system:tool_call', 'assistant:text'])
    expect((rows[3]!.payload as { text: string }).text).toBe('While it works, here is what I know.')
    expect(lastSeq()).toBe(before)
    expect(lastSeq()).toBe(rows.at(-1)!.seq)
  })

  it('the screen gets each step as its card, numbered within its launch and never as a conversation seq', async () => {
    const { a } = await setup()
    const sent = events.filter((e) => e.type === 'subagent_event')
    expect(sent.map((e) => (e as { stepSeq: number }).stepSeq)).toEqual([1, 2, 3, 4])
    expect(sent.some((e) => 'seq' in e)).toBe(false)
    expect(leaks(sent, [INPUT_SECRET, OUTPUT_SECRET])).toEqual([])
    expect(sent.at(-1)).toMatchObject({ parentCallId: AGENT, step: { type: 'message_delta', text: `The boundaries test holds. ${WORDS}` } })

    const page = (await rpc('messages.subagent', { sessionId: a.id, parentCallId: AGENT })) as StoredMessage[]
    expect(page.map((r) => r.seq)).toEqual([1, 2, 3, 4])
    expect(leaks(page, [INPUT_SECRET, OUTPUT_SECRET])).toEqual([])
    expect(leaks(page, [WORDS, THOUGHT])).toEqual([WORDS, THOUGHT])
    expect(((await rpc('messages.subagent', { sessionId: a.id, parentCallId: AGENT, afterSeq: 2, limit: 1 })) as StoredMessage[]).map((r) => r.seq)).toEqual([3])
    expect(leaks(await rpc('messages.load', { sessionId: a.id, limit: 50 }))).toEqual([])
  })

  it('another session never reads them: sessions read and find, search, the handoff record, the memory', async () => {
    const { a } = await setup()
    const orc = await mgr.assistantSlot.assistant()
    const tools = adapter.lastCentraluTools!
    for (const read of [await tools.run('sessions', { action: 'read', args: { sessionId: a.id } }), await mgr.assistantSlot.runCentraluTool(orc.id, 'sessions', { action: 'read', args: { sessionId: a.id } })]) {
      expect(read.text).toContain('here is what I know.')
      expect(leaks(read.text)).toEqual([])
    }
    for (const q of [INPUT_SECRET, OUTPUT_SECRET, WORDS, THOUGHT]) {
      expect((await tools.run('sessions', { action: 'find', args: { words: q } })).text).toContain('Nothing in past conversations matches.')
      expect(await rpc('messages.search', { query: q })).toEqual([])
    }
    const listed = await tools.run('sessions', { action: 'find' })
    expect(listed.text).toContain(a.id.slice(0, 8))
    expect(leaks(listed.text)).toEqual([])

    const record = await mgr.handoffs.handoffNotes.exportHandoffRecord(a.id, 'codex')
    expect(record.text).toContain('here is what I know.')
    expect(leaks(record.text)).toEqual([])
    expect(leaks(readFileSync(record.path, 'utf8'))).toEqual([])

    for (const e of subagentWork(orc.id)) adapter.handleOf(orc.id)!.emitEvent(e)
    await mgr.processes.switchTool(orc.id, 'codex')
    await mgr.processes.resumeSession(orc.id)
    expect(leaks(codexAdapter.lastOpts?.systemPromptAppend ?? '')).toEqual([])
  })

  it('they follow the session into the session archive, and go with it for good', async () => {
    const { a } = await setup()
    await rpc('agents.deleteSession', { sessionId: a.id })
    expect(leaks(await rpc('trash.read', { sessionId: a.id }))).toEqual([])
    expect((await rpc('messages.subagent', { sessionId: a.id, parentCallId: AGENT }) as StoredMessage[]).length).toBe(4)
    await rpc('trash.purge', { sessionId: a.id })
    expect(store.messages.loadSubagentMessages(a.id, AGENT)).toEqual([])
  })
})

describe('a failed turn is recorded (#107)', () => {
  it('an error is stored as a marker row, and the session state becomes error', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    adapter.handleOf(s.id)!.emitError("The 'opus[1m]' model is not supported")

    const rows = store.messages.loadMessages(s.id, 50)
    const marker = rows.find((r) => r.kind === 'marker')
    expect(marker).toBeDefined()
    expect(marker!.payload).toMatchObject({ type: 'error', error: { message: "The 'opus[1m]' model is not supported" } })

    const listed = (await rpc('sessions.list', {})) as SessionInfo[]
    expect(listed.find((x) => x.id === s.id)?.state).toBe('error')
  })
})

describe('resets, notices and switches the tool made (#304)', () => {
  const start = async (model?: string) => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', {
      projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask', ...(model ? { model } : {}),
    })) as SessionInfo
    return { p, s, h: adapter.last! }
  }
  const markers = (sessionId: string) =>
    store.messages.loadMessages(sessionId, 100).filter((r) => r.kind === 'marker').map((r) => r.payload as { type: string; text?: string })

  it('what the tool says while a new session is starting is recorded once the session exists (codex configWarning)', async () => {
    const p = await addProject()
    const text = 'Codex is ignoring 2 unrecognized configuration settings.'
    const create = adapter.createSession.bind(adapter)
    adapter.createSession = async (opts, emit) => {
      emit({ type: 'notice', sessionId: opts.sessionId, level: 'warning', text, oncePerSession: true })
      const h = await create(opts, emit)
      h.emitEvent({ type: 'notice', sessionId: opts.sessionId, level: 'warning', text, oncePerSession: true })
      return h
    }
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo

    expect(markers(s.id).map((m) => m.text)).toEqual([text])
    const sent = events.filter((e) => e.sessionId === s.id).map((e) => [e.type, (e as { seq?: number }).seq])
    expect(sent).toEqual([['session_created', undefined], ['notice', 1]])
  })

  it('a reset is a marker in the record and empties the context gauge', async () => {
    const { s, h } = await start()
    h.emitContext(15967, 200000)
    h.emitEvent({ type: 'conversation_reset', sessionId: s.id, trigger: 'clear' })

    expect(markers(s.id)).toEqual([expect.objectContaining({ type: 'conversation_reset', trigger: 'clear' })])
    const sent = events.find((e) => e.type === 'conversation_reset') as { seq?: number }
    expect(typeof sent.seq).toBe('number')
    const listed = ((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === s.id)!
    expect(listed.context).toBeNull()
  })

  it('a compaction leaves the context gauge until the next reading, also when it reports a size (#3183)', async () => {
    const { s, h } = await start()
    const listed = async () => ((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === s.id)!.context
    h.emitEvent({ type: 'compaction', sessionId: s.id, failed: false, before: 964_000, after: 8_800 })
    expect(await listed()).toBeNull()

    h.emitContext(964_000, 1_000_000)
    h.emitEvent({ type: 'compaction', sessionId: s.id, failed: true, reason: 'Not enough messages to compact.' })
    h.emitEvent({ type: 'compaction', sessionId: s.id, failed: false })
    expect(await listed()).toEqual({ used: 964_000, window: 1_000_000, exactness: 'exact' })

    h.emitEvent({ type: 'compaction', sessionId: s.id, failed: false, before: 964_000, after: 8_800 })
    expect(await listed()).toEqual({ used: 964_000, window: 1_000_000, exactness: 'exact' })
    h.emitContext(118_000, 1_000_000)
    const want = { used: 118_000, window: 1_000_000, exactness: 'exact' }
    expect(await listed()).toEqual(want)
    expect(store.sessions.listSessions().find((x) => x.id === s.id)!.context).toEqual(want)
  })

  it('a notice is a marker, and one marked once per session is kept once, even across restarts', async () => {
    const { s, h } = await start()
    const warning = 'Codex is ignoring 2 unrecognized configuration settings. Check for typos or deprecated settings.'
    h.emitEvent({ type: 'notice', sessionId: s.id, level: 'warning', text: warning, oncePerSession: true })
    h.emitEvent({ type: 'notice', sessionId: s.id, level: 'warning', text: warning, oncePerSession: true })
    await rpc('agents.restartSession', { sessionId: s.id })
    adapter.last!.emitEvent({ type: 'notice', sessionId: s.id, level: 'warning', text: warning, oncePerSession: true })
    adapter.last!.emitEvent({ type: 'notice', sessionId: s.id, level: 'warning', text: 'blocked by hook' })
    adapter.last!.emitEvent({ type: 'notice', sessionId: s.id, level: 'warning', text: 'blocked by hook' })

    expect(markers(s.id).map((m) => m.text)).toEqual([warning, 'blocked by hook', 'blocked by hook'])
    expect(events.filter((e) => e.type === 'notice')).toHaveLength(3)
  })

  it('a model switch the tool made is recorded without a restart and sent as the host snapshot', async () => {
    const { p, s, h } = await start('opus')
    h.emitEvent({
      type: 'settings_changed', sessionId: s.id, model: 'claude-sonnet-4-6', effort: null, verbosity: null, serviceTier: null, by: 'tool',
    })

    expect(adapter.last).toBe(h)
    expect(h.disposed).toBe(false)
    const listed = ((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === s.id)!
    expect(listed.model).toBe('claude-sonnet-4-6')
    expect(events.filter((e) => e.type === 'settings_changed')).toEqual([
      { type: 'settings_changed', sessionId: s.id, model: 'claude-sonnet-4-6', effort: null, verbosity: null, serviceTier: null, by: 'tool' },
    ])
    const defaults = ((await rpc('projects.list', {})) as { id: string; defaultModels: Record<string, unknown> }[]).find((x) => x.id === p.id)
    expect(defaults?.defaultModels.claude).toBeUndefined()
    await rpc('agents.updateSettings', { sessionId: s.id, model: 'claude-sonnet-4-6' })
    expect(adapter.last).toBe(h)
  })

  it("a switch the tool made does not overwrite a choice the person saved mid-turn; the turn's end applies theirs", async () => {
    const { s, h } = await start('opus')
    await rpc('agents.send', { sessionId: s.id, text: 'work' })
    await rpc('agents.updateSettings', { sessionId: s.id, model: 'haiku' })
    expect(events.filter((e) => e.type === 'settings_changed')).toMatchObject([{ model: 'haiku', person: true }])
    events.length = 0
    h.emitEvent({
      type: 'settings_changed', sessionId: s.id, model: 'claude-sonnet-4-6', effort: null, verbosity: null, serviceTier: null, by: 'tool',
    })
    expect(((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === s.id)!.model).toBe('haiku')
    expect(events.some((e) => e.type === 'settings_changed')).toBe(false)

    h.finishTurn()
    await vi.waitFor(() => expect(adapter.last).not.toBe(h))
    expect(adapter.lastOpts?.model).toBe('haiku')
  })
})

describe('a stop the person has seen (#3098)', () => {
  const stopped = async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const stop = async () => {
      await rpc('agents.send', { sessionId: s.id, text: 'go on' })
      adapter.handleOf(s.id)!.emitEvent({ type: 'state_change', sessionId: s.id, state: 'waiting_input', reason: INTERRUPTED_BY_TOOL })
      return row()
    }
    const row = async () => ((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === s.id)!
    return { s, stop, row }
  }
  const unreadBefore3098 = (r: SessionInfo) => r.lastSeq > r.lastReadSeq!

  it.each(['sessions.markRead', 'sessions.clearError'])('%s marks it seen for every window and for the next start, and touches nothing else', async (method) => {
    const { s, stop, row } = await stopped()
    const before = await stop()
    expect([inInbox(before), unreadBefore3098(before)]).toEqual([true, true])
    const mark = events.length
    await rpc(method, { sessionId: s.id, seq: before.lastSeq })
    const interruption = { ...before.interruption, seen: true }
    expect(events.slice(mark)).toEqual([{ type: 'interruption', sessionId: s.id, interruption }])
    const after = await row()
    expect(after).toEqual({ ...before, interruption, lastReadSeq: before.lastSeq })
    expect([inInbox(after), unreadBefore3098(after)]).toEqual([false, false])
    expect(store.sessions.listSessions().find((x) => x.id === s.id)!.interruption).toEqual(interruption)
    await rpc(method, { sessionId: s.id, seq: before.lastSeq })
    expect(events).toHaveLength(mark + 1)
  })

  it('leaves a newer stop unseen when an older window gives the number of a row it read before it', async () => {
    const { s, stop, row } = await stopped()
    const first = await stop()
    const second = await stop()
    await rpc('sessions.markRead', { sessionId: s.id, seq: first.lastSeq })
    expect(inInbox(await row())).toBe(true)
    await rpc('sessions.markRead', { sessionId: s.id, seq: second.lastSeq })
    expect(inInbox(await row())).toBe(false)
    expect(inInbox(await stop())).toBe(true)
  })

  it.each(['sessions.markRead', 'sessions.clearError'])('%s for a stop leaves the next one unseen, though no row came between them', async (method) => {
    const clock = vi.spyOn(Date, 'now')
    const { s, row } = await stopped()
    const h = adapter.handleOf(s.id)!
    const hitLimit = async (at: number) => {
      clock.mockReturnValue(at)
      h.emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
      h.emitEvent({ type: 'limit_reached', sessionId: s.id })
      const { lastSeq, interruption } = await row()
      const fails = () => h.emitEvent({ type: 'error', sessionId: s.id, error: { code: 'internal', message: 'You have hit your limit', retryable: false } })
      return { mark: { sessionId: s.id, seq: lastSeq, at: interruption!.at }, fails }
    }
    const first = await hitLimit(1_000)
    first.fails()
    const seenFirst = { ...first.mark, seq: (await row()).lastSeq }
    const second = await hitLimit(2_000)
    expect(second.mark.seq).toBe(seenFirst.seq)
    await rpc(method, seenFirst)
    expect(inInbox(await row())).toBe(true)
    second.fails()
    await rpc(method, seenFirst)
    expect(inInbox(await row())).toBe(true)
    expect(await rpc(method, second.mark)).not.toMatchObject({ newer: true })
    expect(inInbox(await row())).toBe(false)
  })

  it.each(['a stop already seen', 'a stop whose Done is on its way'])('an error that comes at rest stands in the Inbox until its own Done, after %s', async (when) => {
    const { s, stop, row } = await stopped()
    const { lastSeq: seq, interruption } = await stop()
    const done = () => rpc('sessions.clearError', { sessionId: s.id, seq, at: interruption!.at })
    vi.spyOn(Date, 'now').mockReturnValue(interruption!.at + 1)
    if (when === 'a stop already seen') await done()
    adapter.handleOf(s.id)!.emitError('the conversation could not be opened again')
    expect(await done()).toMatchObject({ cleared: false, newer: true })
    const failed = await row()
    expect([failed.state, inInbox(failed)]).toEqual(['error', true])
    await rpc('sessions.clearError', { sessionId: s.id, seq: failed.lastSeq, at: failed.interruption!.at })
    const after = await row()
    expect([after.state, inInbox(after)]).toEqual(['idle', false])
  })
})

describe("clearing a session's error (#1549)", () => {
  const failed = async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    adapter.handleOf(s.id)!.emitError('app-server exited (code 0)')
    const row = async () => ((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === s.id)!
    return { s, row }
  }

  it('moves an error session to idle, and keeps the error line in the transcript', async () => {
    const { s, row } = await failed()
    const seen = (await row()).lastSeq
    expect((await row()).state).toBe('error')
    expect(await rpc('sessions.clearError', { sessionId: s.id, seq: seen })).toEqual({ ok: true, cleared: true, newer: false })
    const after = await row()
    expect(after.state).toBe('idle')
    const line = store.messages.loadMessages(s.id, 50).find((r) => r.kind === 'marker')
    expect(line!.payload).toMatchObject({ type: 'error', error: { message: 'app-server exited (code 0)' } })
  })

  it('says idle to every window, and marks the session again on a later error', async () => {
    const { s, row } = await failed()
    const mark = events.length
    await rpc('sessions.clearError', { sessionId: s.id, seq: (await row()).lastSeq })
    expect(events.slice(mark)).toContainEqual(expect.objectContaining({ type: 'state_change', sessionId: s.id, state: 'idle' }))
    adapter.handleOf(s.id)!.emitError('a new failure')
    expect((await row()).state).toBe('error')
  })

  it('clears only the error the person saw: a later error stays', async () => {
    const { s, row } = await failed()
    const seenA = (await row()).lastSeq
    adapter.handleOf(s.id)!.emitError('error B, after a Continue the person did not see')
    const b = await row()
    expect(b.lastSeq).toBeGreaterThan(seenA)
    const mark = events.length
    expect(await rpc('sessions.clearError', { sessionId: s.id, seq: seenA })).toEqual({ ok: true, cleared: false, newer: true })
    const after = await row()
    expect(after.state).toBe('error')
    expect(events.slice(mark).filter((e) => e.type === 'state_change')).toEqual([])
  })

  it('leaves a session that is not in error exactly as it is, and says so', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    await rpc('agents.send', { sessionId: s.id, text: 'x' })
    const row = async () => ((await rpc('sessions.list', {})) as SessionInfo[]).find((x) => x.id === s.id)!
    const before = await row()
    expect(before.state).not.toBe('error')
    const mark = events.length
    expect(await rpc('sessions.clearError', { sessionId: s.id, seq: before.lastSeq })).toEqual({ ok: true, cleared: false, newer: false })
    expect((await row()).state).toBe(before.state)
    expect(events.slice(mark).filter((e) => e.type === 'state_change')).toEqual([])
  })

  it('refuses a session that does not exist', async () => {
    await expect(rpc('sessions.clearError', { sessionId: 'no-such-session', seq: 1 })).rejects.toThrow(/not found/i)
  })
})
