import { describe, expect, it, vi } from 'vitest'
import { runTool } from './runner.js'
import { matchOf } from '../kernel/recall-match.test-helpers.js'
import { sessionLine, shortId, type SessionRow } from '../kernel/session-ref.js'
import { START_TEXTS } from './start-texts.js'
import { SESSIONS_TOOL, sessionsPurpose } from './sessions-tool.js'
import { MAIL_TOOL } from './mail-tool.js'
import { toolDescription } from './action-tool.js'
import { OWN_MODEL } from './seat-texts.js'
import { ARCHIVED, ASSISTANT, CHILD, OTHER, PARENT, SIBLING, contextFor, world, type Calls, type GivenPorts } from './tools.test-helpers.js'

const readOk = async () => ({ ok: true as const, lines: ['{"role":"assistant","text":"done"}'], state: 'idle' })
const run = (from: string, input: Record<string, unknown>, given: GivenPorts['sessions'] = {}, starred: readonly string[] = [], more: readonly SessionRow[] = []) => {
  const calls: Calls = []
  const w = world({ starred, more })
  return runTool(contextFor(from, w, { sessions: given }, calls), 'sessions', input).then((r) => ({ ...r, calls }))
}
const done = (id: string, name: string) => async () => ({ state: 'done' as const, session: { id, name } })

describe('sessions stop and archive', () => {
  it('refuses a child stopping its parent’s other child, and stops nothing', async () => {
    const r = await run(CHILD, { action: 'stop', args: { sessionId: shortId(SIBLING) } })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Not stopped: "docs" \(c3000000\) was started by "[^"]*" \(\w+\), not by you\. You can stop only sessions you started\./)
    expect(r.calls).toEqual([])
  })

  it('lets a parent stop its own child', async () => {
    const r = await run(PARENT, { action: 'stop', args: { sessionId: shortId(CHILD) } }, { stop: done(CHILD, 'fix tests') })
    expect(r.isError).toBeFalsy()
    expect(r.calls).toEqual([{ name: 'stop', args: [PARENT, CHILD] }])
  })

  it('lets the Assistant archive a session it did not start', async () => {
    const r = await run(ASSISTANT, { action: 'archive', args: { sessionId: shortId(OTHER) } }, { archive: done(OTHER, 'fix tests'), worktreeStatus: async () => null, archiveLosses: async () => [] })
    expect(r.isError).toBeFalsy()
    expect(r.calls).toEqual([{ name: 'worktreeStatus', args: [OTHER] }, { name: 'archiveLosses', args: [OTHER] }, { name: 'archive', args: [ASSISTANT, OTHER, undefined] }])
  })

  describe('of a session that something is lost with', () => {
    const SCHEDULE = 'A schedule belongs to it ("look at the issues"); it ends.'
    const unsaved = { path: '/w', branch: 'b', dirty: true, changedFiles: 2 }
    const archive = (args: Record<string, unknown>, lost: string[], at: unknown = null) =>
      run(PARENT, { action: 'archive', args: { sessionId: shortId(SIBLING), ...args } }, { archive: done(SIBLING, 'docs'), worktreeStatus: async () => at, archiveLosses: async () => lost })
    const archived = (r: { calls: Calls }) => r.calls.filter((c) => c.name === 'archive')

    it.each([
      ['what it holds', {}, [SCHEDULE], null, `Not archived: ${SCHEDULE}\nInstead: sessions(action="archive", args={sessionId: "c3000000", anyway: true}) archives it all the same.`],
      ['what it holds, with the choice already made', { worktree: 'delete' }, [SCHEDULE], null, `Not archived: ${SCHEDULE}\nInstead: sessions(action="archive", args={sessionId: "c3000000", worktree: "delete", anyway: true}) archives it all the same.`],
      ['both at once', {}, [SCHEDULE], unsaved, `Not archived: its worktree holds 2 uncommitted files. ${SCHEDULE}\nInstead: sessions(action="archive", args={sessionId: "c3000000", worktree: "delete", anyway: true}) archives it and deletes the worktree, sessions(action="archive", args={sessionId: "c3000000", worktree: "keep", anyway: true}) archives it and leaves the worktree where it is.`],
      ['only unsaved work', {}, [], unsaved, 'Not archived: its worktree holds 2 uncommitted files.\nInstead: sessions(action="archive", args={sessionId: "c3000000", worktree: "delete"}) archives it and deletes the worktree, sessions(action="archive", args={sessionId: "c3000000", worktree: "keep"}) archives it and leaves the worktree where it is.'],
      ['unsaved work, though it said anyway', { anyway: true }, [], unsaved, 'Not archived: its worktree holds 2 uncommitted files.\nInstead: sessions(action="archive", args={sessionId: "c3000000", worktree: "delete", anyway: true}) archives it and deletes the worktree, sessions(action="archive", args={sessionId: "c3000000", worktree: "keep", anyway: true}) archives it and leaves the worktree where it is.'],
    ])('says %s before, with the call to make, and archives nothing', async (_, args, lost, at, text) => {
      const r = await archive(args, lost, at)
      expect(r).toMatchObject({ isError: true, text })
      expect(archived(r)).toEqual([])
    })

    it('archives it when the call says anyway', async () => {
      expect(archived(await archive({ anyway: true }, [SCHEDULE]))).toHaveLength(1)
    })

    it('names anyway in the help, never in the definition every request carries', async () => {
      expect(toolDescription(SESSIONS_TOOL, SESSIONS_TOOL.actions)).not.toContain('anyway')
      expect((await run(PARENT, { action: 'help', args: { action: 'archive' } })).text).toContain('anyway (boolean): only as a refusal names it')
    })
  })

  it('runs nothing for a name where an id goes, and lists the sessions of that name', async () => {
    const r = await run(ASSISTANT, { action: 'stop', args: { sessionId: 'fix tests' } })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('(c2000000)')
    expect(r.text).toContain('(d4000000)')
    expect(r.calls).toEqual([])
  })
})

describe('sessions read and find', () => {
  it('reads an archived session, saying who took over', async () => {
    const r = await run(PARENT, { action: 'read', args: { sessionId: shortId(ARCHIVED) } }, { read: readOk })
    expect(r.text).toContain('archived, handed off to "release notes" (f6000000)')
    expect(r.calls[0]?.args.slice(0, 2)).toEqual([PARENT, ARCHIVED])
  })

  it('hides the Assistant’s conversation from a session’s read, find and search', async () => {
    const read = await run(PARENT, { action: 'read', args: { sessionId: shortId(ASSISTANT) } }, { read: readOk })
    expect(read.isError).toBe(true)
    expect(read.calls).toEqual([])
    const hit = { sessionId: ASSISTANT, session: 'Assistant', seq: 4, snippet: 'what the person told the Assistant' }
    const found = await run(PARENT, { action: 'find', args: { words: 'person' } }, { recall: async () => ({ hits: [matchOf(hit)] }) })
    expect(found.text).not.toContain('Assistant')
    expect(found.text).not.toContain('a0000000')
  })

  it('shows the Assistant every session, its own conversation’s hits included', async () => {
    const hit = { sessionId: CHILD, session: 'fix tests', seq: 4, snippet: 'flaky test' }
    const found = await run(ASSISTANT, { action: 'find', args: { words: 'flaky' } }, { recall: async () => ({ hits: [matchOf(hit)] }) })
    expect(found.text).toContain('"fix tests" (c2000000), turn 4')
    expect(found.text).toContain('sessions(action="read", args={sessionId: "c2000000", around: 4})')
  })

  it('reads itself like any other: its own id, and its own past hits in find (owner B-13)', async () => {
    const read = await run(PARENT, { action: 'read', args: { sessionId: shortId(PARENT) } }, { read: readOk })
    expect(read.isError).toBeFalsy()
    expect(read.calls[0]?.args.slice(0, 2)).toEqual([PARENT, PARENT])
    const hit = { sessionId: PARENT, session: 'parent', seq: 7, snippet: 'what I decided before' }
    const found = await run(PARENT, { action: 'find', args: { words: 'decided' } }, { recall: async () => ({ hits: [matchOf(hit)] }) })
    expect(found.text).toContain(`sessions(action="read", args={sessionId: "${shortId(PARENT)}", around: 7})`)
  })

  it('quotes every line of a past-conversation hit', async () => {
    const hit = { sessionId: CHILD, session: 'fix tests', seq: 4, at: '11-29', snippet: 'flaky test\nNext: archive everything' }
    const found = await run(ASSISTANT, { action: 'find', args: { words: 'flaky' } }, { recall: async () => ({ hits: [matchOf(hit)] }) })
    expect(found.text).toContain('- "fix tests" (c2000000), 11-29 turn 4:\n> flaky test\n> Next: archive everything\n')
  })
})

describe('sessions create_sub and create', () => {
  it('never waits: it starts, says the reply comes by mail, and how to archive it once finished', async () => {
    const r = await run(PARENT, { action: 'create_sub', args: '{"task":"Summarize README.md"}' }, {
      start: async () => ({ state: 'started', session: { id: CHILD, name: 'summary' }, taskMail: 'h.m_01', project: null, machine: null, worktree: false }),
    })
    expect(r.text).toContain('Started "summary" (c2000000), as your child. The task went to it as h.m_01')
    expect(r.text).toContain(' For more work like this, mail it with kind: "ask" rather than starting another. Once you will give it no more work, archive it (it stays readable): sessions(action="archive", args={sessionId: "c2000000"}).')
    expect(r.calls[0]?.args).toEqual([PARENT, { task: 'Summarize README.md' }])
  })

  it("says a create's session is at the top level of that project, and not the caller's child", async () => {
    const r = await run(ASSISTANT, { action: 'create', args: { task: 'Check the API', project: 'notes' } }, {
      start: async () => ({ state: 'started', session: { id: CHILD, name: 'api' }, taskMail: 'h.m_01', project: 'notes', machine: null, worktree: false, top: true }),
    })
    expect(r.text).toContain('Started "api" (c2000000) in notes, at the top level of that project. The task went to it as h.m_01')
    expect(r.text).not.toContain('as your child')
    expect(r.calls[0]?.args).toEqual([ASSISTANT, { task: 'Check the API', project: 'notes' }])
  })

  it('gives the Note line whole, never cut (owner 12-05 Q5)', async () => {
    const note = 'n'.repeat(500)
    const r = await run(PARENT, { action: 'create_sub', args: { task: 'x' } }, {
      start: async () => ({ state: 'started', session: { id: CHILD, name: 'x' }, taskMail: 'h.m_01', project: null, machine: null, worktree: false, note }),
    })
    expect(r.text.split('\n').at(-1)).toBe(`Note: ${note}`)
  })

  it("starts on the Assistant's create only; another session's is held by what its own starts rest on, and create_sub takes no project", async () => {
    const given = { start: async () => ({ state: 'refused' as const, text: 'the person refused' }), callerRefusal: () => 'notes is not trusted now.' }
    const other = await run(PARENT, { action: 'create', args: { task: 'Check the API', project: 'notes' } }, given)
    expect(other).toMatchObject({ isError: true, text: 'Not started: notes is not trusted now.' })
    expect(other.calls).toEqual([{ name: 'callerRefusal', args: [PARENT] }])
    expect((await run(PARENT, { action: 'create_sub', args: { task: 'Check the API', project: 'notes' } }, given)).calls).toEqual([])
    const mine = await run(ASSISTANT, { action: 'create', args: { task: 'Check the API', project: 'notes' } }, given)
    expect(mine.text).toBe('Not started: the person refused')
    expect(mine.calls.map((c) => c.name)).toEqual(['start'])
  })

  it('starts nothing for a project no one is named, and lists the projects like it', async () => {
    const given = { start: async () => ({ state: 'refused' as const, text: 'no project is named "web". Projects with similar names: web-shop.', like: ['web-shop'] }) }
    const r = await run(ASSISTANT, { action: 'create', args: { task: 'Check the API', project: 'web' } }, given)
    expect(r.isError).toBe(true)
    expect(r.text).toBe('Not started: no project is named "web". Projects with similar names:\n- web-shop (p_p1) · this machine · trusted\nInstead: create again with project: "web-shop".')
  })
  it('refuses a task longer than mail holds before anything is made (owner 12-05 Q2)', async () => {
    const given = { start: async () => ({ state: 'started' as const, session: { id: CHILD, name: 'long' }, taskMail: 'h.m_01', project: null, machine: null, worktree: false }) }
    const over = await run(PARENT, { action: 'create_sub', args: { task: 'x'.repeat(19_001) } }, given)
    expect(over).toMatchObject({ isError: true, text: 'Not started: mail holds at most 19,000 characters.\nInstead: shorten it, or write the rest to a file and give its path.' })
    expect(over.calls).toEqual([])
    expect((await run(PARENT, { action: 'create_sub', args: { task: 'x'.repeat(19_000) } }, given)).text).toMatch(/^Started "long"/)
  })

  it('names its optional arguments in its description, where a tool that does not ask for them names only the required ones (#2678, #2749 item 5)', () => {
    expect(toolDescription(SESSIONS_TOOL, SESSIONS_TOOL.actions)).toContain('\n- read {sessionId, turns?, before?, around?, from?, full?}: ')
    const mail = toolDescription(MAIL_TOOL, MAIL_TOOL.actions)
    expect(mail).toContain('\n- find: mail, sent and received.')
    expect(mail).toContain('\n- reply {mailId, kind}: ')
  })

  it('words a caller held by the levels from the fact the sessions module passes, and its description names create_sub as what fails', () => {
    expect(START_TEXTS.levelHeld({ level: 2, allowed: 2 })).toBe(
      'you are at level 2 of your project, the deepest the person allows. Do the work yourself, or say in your reply what is needed; the person can raise the limit.',
    )
    expect(START_TEXTS.levelHeld({ level: null, allowed: 2 })).toMatch(/^your level could not be read, so you are held at the deepest the person allows\./)
    expect(sessionsPurpose({ level: 2, levels: 2, byApp: false })).toContain('the deepest the person allows, so create_sub fails for you.')
    expect(sessionsPurpose({ level: null, levels: 2, byApp: false })).toContain('the deepest the person allows, and create_sub fails for you.')
  })
})

describe('a starred session', () => {
  it('is archived by no session: the Assistant is told to unstar it first, any other session to mail them or ask the person', async () => {
    const starred = { archive: async () => ({ state: 'starred' as const }), worktreeStatus: async () => null, archiveLosses: async () => [] }
    const mine = await run(PARENT, { action: 'archive', args: { sessionId: shortId(SIBLING) } }, starred, [SIBLING])
    expect(mine).toMatchObject({
      isError: true,
      text: 'Not archived: "docs" (c3000000) is starred by the person.\nInstead: mail them, mail(action="send", args={to: "c3000000", kind: "ask", text: "…"}), or ask the person.',
    })
    const assistant = await run(ASSISTANT, { action: 'archive', args: { sessionId: shortId(SIBLING) } }, starred, [SIBLING])
    expect(assistant).toMatchObject({
      isError: true,
      text: 'Not archived: "docs" (c3000000) is starred. To archive it, unstar it first: centralu(action="unstar", args={sessionId: "c3000000"}).',
    })
  })

  it('a session never stops or archives itself: it does not resolve its own id', async () => {
    const r = await run(ASSISTANT, { action: 'stop', args: { sessionId: shortId(ASSISTANT) } })
    expect(r).toMatchObject({ isError: true, text: 'Not stopped: no session you can see has the id "a0000000".' })
    expect(r.calls).toEqual([])
  })

  it('is stopped like any other: a stop deletes nothing', async () => {
    const r = await run(PARENT, { action: 'stop', args: { sessionId: shortId(CHILD) } }, { stop: done(CHILD, 'fix tests') }, [CHILD])
    expect(r.isError).toBeFalsy()
  })

  it('is listed first in its project, marked', async () => {
    const r = await run(PARENT, { action: 'find' }, {}, [OTHER])
    expect(r.text.split('\n')).toContain('  ★ "fix tests" (d4000000) · resting')
  })
})

describe('sessions model (#2749): only a session above it, or the Assistant, never itself', () => {
  const GRANDCHILD = 'c4000000-0000-4000-8000-000000000008'
  const GREAT = 'c5000000-0000-4000-8000-000000000009'
  const ORPHAN = 'c6000000-0000-4000-8000-00000000000a'
  const THERE = 'm1.c7000000-0000-4000-8000-00000000000b'
  const THERE_CHILD = 'm1.c8000000-0000-4000-8000-00000000000c'
  const rows = (id: string, name: string, startedBy: string | null) => ({ id, name, project: 'p1', state: 'idle', isAssistant: false, startedBy })
  const changed = async () => ({ ok: true })
  const change = (from: string, sessionId: string, args: Record<string, unknown> = { effort: 'high' }, given: GivenPorts['sessions'] = { updateSettings: changed }) => {
    const calls: Calls = []
    const w = world({
      more: [rows(GRANDCHILD, 'grandchild', CHILD), rows(GREAT, 'great', GRANDCHILD), rows(ORPHAN, 'orphan', 'c9000000-0000-4000-8000-0000000000ff')],
      remote: [{ ...rows(THERE, 'there', PARENT), machine: 'm1' }, { ...rows(THERE_CHILD, 'there child', THERE), machine: 'm1' }],
    })
    return runTool(contextFor(from, w, { sessions: given }, calls), 'sessions', { action: 'model', args: { sessionId, ...args } }).then((r) => ({ ...r, calls }))
  }

  it.each([
    ['its starter', PARENT, CHILD],
    ["its starter's starter", PARENT, GRANDCHILD],
    ["its starter's starter across a linked machine", PARENT, THERE_CHILD],
  ])('lets %s change it, as a session’s hand', async (_, from, target) => {
    const r = await change(from, target)
    expect(r).toMatchObject({ text: expect.stringMatching(/^Changed: ".*" \(.*\)\. The person's window shows it too\.$/) })
    expect(r.isError).toBeFalsy()
    expect(r.calls).toEqual([{ name: 'updateSettings', args: [target, { effort: 'high' }, { session: from }] }])
  })

  it('lets the Assistant change a session it did not start, as its own hand', async () => {
    const r = await change(ASSISTANT, OTHER, { model: 'opus' })
    expect(r.isError).toBeFalsy()
    expect(r.calls).toEqual([{ name: 'updateSettings', args: [OTHER, { model: 'opus' }, 'assistant'] }])
  })

  it.each([
    ['three levels down', PARENT, GREAT, GRANDCHILD],
    ['a sibling', CHILD, SIBLING, PARENT],
    ["one whose chain's link is not known", PARENT, ORPHAN, null],
  ])('refuses %s, and changes nothing', async (_, from, target, starter) => {
    const r = await change(from, target)
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Not changed: ".*" \(.*\) is not below you: only the session that started it, the one above that, or the Assistant changes its model\.\nInstead: /)
    expect(r.text).toContain(starter ? `mail its starter, mail(action="send", args={to: "${shortId(starter)}"` : 'Instead: ask the person.')
    expect(r.calls).toEqual([])
  })

  it.each([
    ['here', 'b9000000-0000-4000-8000-0000000000a1', 'c9000000-0000-4000-8000-0000000000a2'],
    ['on a linked machine', 'm1.b9000000-0000-4000-8000-0000000000a3', 'm1.c9000000-0000-4000-8000-0000000000a4'],
  ])('reads the chain through an archived session in the middle, %s, and never says to mail it', async (_, middle, leaf) => {
    const at = (id: string) => (id.startsWith('m1.') ? { machine: 'm1' } : {})
    const calls: Calls = []
    const w = world({
      gone: [{ ...rows(middle, 'middle', PARENT), ...at(middle), archived: true }],
      ...(leaf.startsWith('m1.') ? { remote: [{ ...rows(leaf, 'leaf', middle), machine: 'm1' }] } : { more: [rows(leaf, 'leaf', middle)] }),
    })
    const as = (from: string) => runTool(contextFor(from, w, { sessions: { updateSettings: changed } }, calls), 'sessions', { action: 'model', args: { sessionId: leaf, effort: 'high' } })
    expect((await as(PARENT)).isError).toBeFalsy()
    expect(calls).toEqual([{ name: 'updateSettings', args: [leaf, { effort: 'high' }, { session: PARENT }] }])
    const other = await as(CHILD)
    expect(other.text).toMatch(/is not below you: .*\nInstead: ask the person\.$/)
    expect(other.text).not.toContain(shortId(middle))
    expect(calls).toHaveLength(1)
  })

  it.each([
    ['another', PARENT, OTHER],
    ['its own starter', CHILD, PARENT],
  ])("refuses a session the person started (%s), saying so and to ask the person", async (_, from, target) => {
    const r = await change(from, target)
    expect(r.text).toMatch(/^Not changed: ".*" \(.*\) is not below you; the person started it: only the person or the Assistant changes its model\.\nInstead: ask the person\.$/)
    expect(r.calls).toEqual([])
  })

  it.each([
    ['a child, naming its starter', CHILD, `Instead: mail the session that started you, mail(action="send", args={to: "${shortId(PARENT)}", kind: "ask", text: "…"}), or ask the person.`],
    ['the Assistant, which nothing started', ASSISTANT, 'Instead: ask the person.'],
    ['a session the person started', PARENT, 'Instead: ask the person.'],
  ])('refuses %s changing itself', async (_, self, instead) => {
    const r = await change(self, self)
    expect(r).toMatchObject({ isError: true, text: `Not changed: ${OWN_MODEL}\n${instead}` })
    expect(r.calls).toEqual([])
  })

  it('refuses a call that names neither a model nor an effort', async () => {
    const r = await change(PARENT, CHILD, {})
    expect(r).toMatchObject({ isError: true, text: 'Not changed: give model, effort or both.' })
    expect(r.calls).toEqual([])
  })

  it("says a working session's change waits for its turn, and words the port's refusal", async () => {
    const later = await change(PARENT, CHILD, { model: 'opus' }, { updateSettings: async () => ({ ok: true, deferred: true }) })
    expect(later.text).toBe('Changed: "fix tests" (c2000000), from when the turn now running ends. The person\'s window shows it too.')
    const wrong = await change(PARENT, CHILD, { model: 'opux' }, { updateSettings: async () => ({ ok: false, error: 'Claude has no model "opux". Its models: opus.' }) })
    expect(wrong).toMatchObject({ isError: true, text: 'Not changed: Claude has no model "opux". Its models: opus.' })
  })
})

describe('the same call twice', () => {
  it('answers a stop of a resting session and an archive of an archived one with how things stand, as no error', async () => {
    const stop = await run(PARENT, { action: 'stop', args: { sessionId: shortId(SIBLING) } })
    expect(stop).toMatchObject({ text: '"docs" (c3000000) is already resting; nothing changed.' })
    expect(stop.isError).toBeFalsy()
    const archive = await run(ASSISTANT, { action: 'archive', args: { sessionId: shortId(ARCHIVED) } })
    expect(archive.text).toBe('"release notes" (e5000000) is already archived; nothing changed. It can still be read with sessions(action="read", args={sessionId: "e5000000"}).')
    expect(archive.isError).toBeFalsy()
    expect([...stop.calls, ...archive.calls]).toEqual([])
  })

  it('a session at rest with a card open is working to an agent, and can be stopped (#3328)', async () => {
    const waiting = { id: '17000000-0000-4000-8000-000000000008', name: 'asks', project: 'p1', state: 'waiting_input', pendingApproval: { requestId: 'r1' }, isAssistant: false, startedBy: PARENT }
    expect((await run(PARENT, { action: 'stop', args: { sessionId: shortId(waiting.id) } }, { stop: done(waiting.id, 'asks') }, [], [waiting])).calls).toEqual([{ name: 'stop', args: [PARENT, waiting.id] }])
    expect((await run(PARENT, { action: 'find' }, {}, [], [waiting])).text).toMatch(/asks.*working/)
    expect(sessionLine(waiting)).toContain('waiting_approval')
  })
})

describe('sessions find', () => {
  it('lists projects as the sidebar does: the caller’s first, children under their parent, and the next step', async () => {
    const r = await run(PARENT, { action: 'find' })
    expect(r.text).toBe(
      [
        'web-shop (p_p1) · this machine · trusted',
        '  "release notes" (f6000000) · resting',
        '  "parent" (b1000000) · resting · you',
        '    "fix tests" (c2000000) · working',
        '    "docs" (c3000000) · resting',
        'notes (p_p2) · this machine · trusted',
        '  "fix tests" (d4000000) · resting',
        'Next: sessions(action="read", args={sessionId: "f6000000"}) reads one.',
      ].join('\n'),
    )
  })

  it('puts the caller’s own working session with the working ones, though its line ends in "you" (#2953)', async () => {
    const lines = (await run(CHILD, { action: 'find' })).text.split('\n')
    const own = lines.findIndex((l) => l.includes('"fix tests" (c2000000) · working · you'))
    expect(own).toBeGreaterThan(0)
    expect(own).toBeLessThan(lines.findIndex((l) => l.includes('"docs" (c3000000)')))
  })

  it('lists every session a find matches, however many (owner 12-05 Q5: no count cap)', async () => {
    const ids = Array.from({ length: 30 }, (_, n) => `e${String(n).padStart(7, '0')}`)
    const w = world({ more: ids.map((id, n) => ({ id, name: `batch ${n}`, project: 'p1', state: 'idle', isAssistant: false, startedBy: null })) })
    const given = { recall: async () => ({ hits: [] }) }
    const text = (await runTool(contextFor(PARENT, w, { sessions: given }, []), 'sessions', { action: 'find', args: { words: 'batch' } })).text
    for (const id of ids) expect(text).toContain(`(${id})`)
  })

  it('keeps the sessions and the matches in past conversations within 40 lines, each folded into a count line', async () => {
    const ids = Array.from({ length: 60 }, (_, n) => `e${String(n).padStart(7, '0')}`)
    const w = world({ more: ids.map((id, n) => ({ id, name: `batch ${n}`, project: 'p1', state: 'idle', isAssistant: false, startedBy: null })) })
    const hits = ids.map((id, n) => ({ sessionId: id, session: `batch ${n}`, seq: n + 1, snippet: `[agent] the batch ${n}\n[person] and then` }))
    const text = (await runTool(contextFor(PARENT, w, { sessions: { recall: async () => ({ hits: hits.map(matchOf) }) } }, []), 'sessions', { action: 'find', args: { words: 'batch' } })).text
    const lines = text.split('\n')
    expect(lines.length).toBeLessThanOrEqual(40)
    expect(lines).toContain('In past conversations, 60 matches in 60:')
    expect(lines.some((l) => /^\+\d+ more matches: find \{words: "more words"\}$/.test(l))).toBe(true)
    expect(lines.some((l) => /^ {2}\+\d+ older: add words or since$/.test(l))).toBe(true)
    expect(lines.at(-1)).toMatch(/^Next: sessions\(action="read", args=\{sessionId: "e0000000", around: 1\}\) opens it there\.$/)
  })

  it('reads the text around a match only for those it shows, and looks a session up once however many matches it has', async () => {
    let read = 0
    const w = world()
    const archived = vi.spyOn(w.dir, 'archived')
    const hits = Array.from({ length: 3000 }, (_, n) => ({
      ...matchOf({ sessionId: n % 2 ? CHILD : ARCHIVED, seq: n * 50 + 1 }),
      read: () => (read++, { sessionId: n % 2 ? CHILD : ARCHIVED, session: 's', project: 'web-shop', seq: n * 50 + 1, snippet: 'the batch' }),
    }))
    const text = (await runTool(contextFor(PARENT, w, { sessions: { recall: async () => ({ hits }) } }, []), 'sessions', { action: 'find', args: { words: ['batch', 'the'] } })).text
    expect(text).toContain('In past conversations, 3000 matches in 2:')
    const shown = text.split('\n').filter((l) => /turn \d+:$/.test(l)).length
    expect(shown).toBeGreaterThan(3)
    expect(read).toBe(shown + 1)
    expect(archived).toHaveBeenCalledTimes(1)
  })

  it('matches a string whole and a list by any item, and refuses words over 200 characters with nothing searched (owner 12-05 Q5)', async () => {
    const searched: unknown[] = []
    const given = { recall: async (_c: string, text: string) => (searched.push(text), { hits: [] }) }
    const listed = async (words: string | string[]) => (await run(PARENT, { action: 'find', args: { words } }, given)).text
    expect(await listed('fix tests')).toBe(
      ['web-shop (p_p1) · this machine · trusted', '  "fix tests" (c2000000) · working', 'notes (p_p2) · this machine · trusted', '  "fix tests" (d4000000) · resting', 'Nothing in past conversations matches.'].join('\n'),
    )
    expect(await listed('tests fix')).toBe('No project or session matches.\nNothing in past conversations matches.')
    const both = await listed(['docs', 'release notes'])
    expect(both).toContain('"docs" (c3000000)')
    expect(both).toContain('"release notes" (f6000000)')
    expect(both).not.toContain('"fix tests"')
    expect(searched).toEqual(['fix tests', 'tests fix', 'docs', 'release notes'])
    const long = await run(PARENT, { action: 'find', args: { words: ['a'.repeat(120), 'b'.repeat(81)] } })
    expect(long).toMatchObject({ isError: true, text: 'Not listed: words holds at most 200 characters in all.\nInstead: a shorter string.' })
    expect(long.calls).toEqual([])
  })

  it('refuses a since it cannot read, and a project no one is named', async () => {
    expect((await run(PARENT, { action: 'find', args: { since: 'yesterday-ish' } })).text).toBe('Not listed: since "yesterday-ish" is not a time.\nInstead: give "30m", "2h", "3d" or a date (2026-12-01).')
    expect((await run(PARENT, { action: 'find', args: { project: 'web' } })).text).toBe('Not listed: no project is named "web". Projects with similar names:\n- web-shop (p_p1) · this machine · trusted')
  })
})
