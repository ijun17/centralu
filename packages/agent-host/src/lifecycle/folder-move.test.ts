/**
 * The folder move of the Assistant's rename (#2532, lifecycle/folder-move.ts): real files in a folder of the test's own,
 * a real store and a real OpenCode-shaped db; a crash is a throw at a step boundary, and the next start finishes the move.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { folderBeforeMove, JOURNAL, moveAssistantFolders, stoppedNotice, withdrawFolderMoveNotices, type FolderMoveDeps, type MoveStep } from './folder-move.js'
import { PERSON } from '../mail/address.js'
import { world } from '../mail/messages.test-helpers.js'
import { claudeKey, claudeRecords } from '../adapters/claude/folder-records.js'
import { moveFile } from '../adapters/folder-records.js'
import { cursorRecords } from '../adapters/cursor-agent/folder-records.js'
import { openCodeRecords, openCodeRunning } from '../adapters/opencode/folder-records.js'
import type { Os } from '../os/port.js'

const os = realOs()
const { join } = os.paths.path
const sep = os.paths.path.sep

let root: string
let data: string
let store: Store
let running: boolean

const session = (id: string, tool: SessionInfo['tool']): SessionInfo => ({
  id, projectId: null, kind: 'worker', tool, externalId: `${id}-ext`, name: id, autoNamed: false, state: 'idle', lastReadSeq: 0, lastSeq: 0,
  createdAt: 1, waitingSince: null, live: false, model: null, effort: null, verbosity: null, serviceTier: null, permissionPreset: 'normal',
  importedFrom: null, worktree: null, parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
})

const write = (path: string, text: string) => {
  os.files.mkdirSync(os.paths.path.dirname(path), { recursive: true })
  os.files.writeFileSync(path, text)
}
const read = (path: string) => (os.files.existsSync(path) ? os.files.readFileSync(path, 'utf8') : null)

const oldHome = () => join(data, 'orchestrator')
const oldChild = () => join(data, 'orchestrator-agents', '0b9c9f39-6a0e-4c1a-9d8e-3c2f1a7b6d5e')
const lookalike = () => join(data, 'orchestrator-other')
const newHome = () => join(data, 'assistant')
const newChild = () => join(data, 'assistant-agents', '0b9c9f39-6a0e-4c1a-9d8e-3c2f1a7b6d5e')
const claudeDir = (cwd: string) => join(root, 'claude', 'projects', claudeKey(cwd))
const cursorMeta = (id: string) => join(root, 'home', '.cursor', 'acp-sessions', id, 'meta.json')
const ocDb = () => join(root, 'opencode.db')
const slash = (p: string) => (sep === '\\' ? p.replaceAll('\\', '/') : p)

/** A data folder as a build before the move leaves it, with each tool's records of the Assistant and one child */
function seed(): void {
  write(join(oldHome(), '.keep'), '')
  write(join(oldChild(), 'notes.md'), 'child work')
  store.sessions.upsertSession(session('assistant', 'claude'))
  store.sessions.setSessionCwd('assistant', oldHome())
  store.sessions.upsertSession(session('child', 'opencode'))
  store.sessions.setSessionCwd('child', oldChild())
  store.sessions.setTouchedPaths('child', [join(oldChild(), 'notes.md'), join(root, 'elsewhere.md'), join(lookalike(), 'x.md')])
  store.sessions.upsertSession(session('other', 'claude'))
  store.sessions.setSessionCwd('other', join(root, 'project'))
  // A folder whose name starts as the old one's does: not the Assistant's, and never moved
  store.sessions.upsertSession(session('lookalike', 'cursor-agent'))
  store.sessions.setSessionCwd('lookalike', lookalike())
  write(join(claudeDir(oldHome()), 'assistant-ext.jsonl'), '{"n":1}\n{"n":2}\n')
  write(join(claudeDir(oldHome()), 'memory', 'MEMORY.md'), 'remember')
  write(join(claudeDir(join(root, 'project')), 'other-ext.jsonl'), 'not moved')
  write(cursorMeta('c1'), JSON.stringify({ schemaVersion: 1, cwd: oldChild(), title: 'kept' }))
  write(cursorMeta('c2'), JSON.stringify({ schemaVersion: 1, cwd: join(root, 'project') }))
  write(cursorMeta('c3'), JSON.stringify({ schemaVersion: 1, cwd: lookalike() }))
  const db = os.sqlite.open(ocDb())
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT NOT NULL)`)
  const put = db.prepare(`INSERT INTO session VALUES (?, ?)`)
  put.run('o1', slash(oldChild()))
  put.run('o2', slash(join(root, 'project')))
  put.run('o3', slash(`${oldHome()}-lookalike`))
  db.close()
}

function deps(at?: (s: MoveStep) => void, withOs: Os = os): FolderMoveDeps {
  return {
    os: withOs,
    dataDir: data,
    store: { allFolders: () => store.sessions.allFolders(), moveFolders: (moved) => store.sessions.moveFolders(moved) },
    tools: [claudeRecords(withOs, join(root, 'claude')), cursorRecords(withOs, join(root, 'home')), openCodeRecords(withOs, ocDb(), async () => running)],
    log: () => {},
    ...(at ? { at } : {}),
  }
}

const ocRows = () => {
  const db = os.sqlite.open(ocDb(), { readonly: true })
  try {
    return db.prepare<[], { id: string; directory: string }>(`SELECT id, directory FROM session ORDER BY id`).all()
  } finally {
    db.close()
  }
}

/** Everything the move touches, to compare a moved data folder with one the move has not touched */
const state = () => ({
  dataFolders: os.files.readdirSync(data).sort(),
  cwds: ['assistant', 'child', 'other', 'lookalike'].map((id) => store.sessions.sessionCwd(id)),
  touched: store.sessions.getTouchedPaths('child'),
  claudeOld: read(join(claudeDir(oldHome()), 'assistant-ext.jsonl')),
  claudeNew: read(join(claudeDir(newHome()), 'assistant-ext.jsonl')),
  memoryNew: read(join(claudeDir(newHome()), 'memory', 'MEMORY.md')),
  claudeOther: read(join(claudeDir(join(root, 'project')), 'other-ext.jsonl')),
  claudeOldDir: os.files.existsSync(claudeDir(oldHome())),
  cursor: [read(cursorMeta('c1')), read(cursorMeta('c2')), read(cursorMeta('c3'))],
  opencode: ocRows(),
  childFile: read(join(newChild(), 'notes.md')) ?? read(join(oldChild(), 'notes.md')),
})

/** The state a finished move leaves */
const moved = () => ({
  dataFolders: ['assistant', 'assistant-agents'],
  cwds: [newHome(), newChild(), join(root, 'project'), lookalike()],
  touched: [join(newChild(), 'notes.md'), join(root, 'elsewhere.md'), join(lookalike(), 'x.md')],
  claudeOld: null,
  claudeNew: '{"n":1}\n{"n":2}\n',
  memoryNew: 'remember',
  claudeOther: 'not moved',
  claudeOldDir: false,
  cursor: [`${JSON.stringify({ schemaVersion: 1, cwd: newChild(), title: 'kept' })}\n`, JSON.stringify({ schemaVersion: 1, cwd: join(root, 'project') }), JSON.stringify({ schemaVersion: 1, cwd: lookalike() })],
  opencode: [
    { id: 'o1', directory: slash(newChild()) },
    { id: 'o2', directory: slash(join(root, 'project')) },
    { id: 'o3', directory: slash(`${oldHome()}-lookalike`) },
  ],
  childFile: 'child work',
})

beforeEach(() => {
  root = os.files.mkdtempSync(join(os.env.temp, 'cc-folder-move-'))
  data = join(root, 'data')
  store = new Store()
  running = false
  seed()
})

afterEach(() => {
  store.close()
  os.files.rmSync(root, { recursive: true, force: true })
})

describe('the folder move (#2532)', () => {
  it('moves the folders, each tool’s records and the store, and leaves no journal', async () => {
    const out = await moveAssistantFolders(deps())
    expect(out.kind).toBe('moved')
    expect(state()).toEqual(moved())
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(false)
    expect(await moveAssistantFolders(deps())).toEqual({ kind: 'none' })
  })

  it('a dry run says what it would do and touches nothing', async () => {
    const before = state()
    const out = await moveAssistantFolders(deps(), { dryRun: true })
    expect(out.kind).toBe('planned')
    if (out.kind !== 'planned') return
    expect(out.blocked).toEqual([])
    expect(out.lines).toEqual([
      `rename ${oldHome()} to ${newHome()}`,
      `rename ${join(data, 'orchestrator-agents')} to ${join(data, 'assistant-agents')}`,
      'store: 2 session folder(s) to their new names',
      `Claude Code: 2 file(s) from ${claudeDir(oldHome())} to ${claudeDir(newHome())}`,
      `Cursor: 1 conversation folder(s) in ${join(root, 'home', '.cursor', 'acp-sessions')}`,
      `OpenCode: 1 conversation(s) in ${ocDb()}`,
    ])
    expect(state()).toEqual(before)
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(false)
  })

  const steps: MoveStep[] = ['journal', 'folders', 'store', 'tool:Claude Code', 'tool:Cursor', 'tool:OpenCode', 'done']
  it.each(steps)('a crash before %s is finished by the next start', async (crashAt) => {
    await expect(moveAssistantFolders(deps((s) => {
      if (s === crashAt) throw new Error('crash')
    }))).rejects.toThrow('crash')
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(crashAt !== 'journal')
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(false)
  })

  /** An OS whose `op` throws once, for the call `when` picks: a crash inside a file's move */
  const crashingOnce = (op: 'renameSync' | 'unlinkSync', when: (path: string) => boolean): Os => {
    let crashed = false
    return { ...os, files: { ...os.files, [op]: (a: string, b?: string) => {
      if (!crashed && when(a)) {
        crashed = true
        throw new Error('crash')
      }
      return op === 'renameSync' ? os.files.renameSync(a, b!) : os.files.unlinkSync(a)
    } } }
  }

  it.each([
    ['after its copy, before the copy takes its name', crashingOnce('renameSync', (p) => p.endsWith('.centralu-moving'))],
    ['after the copy took its name, before the old one is deleted', crashingOnce('unlinkSync', (p) => p.endsWith('assistant-ext.jsonl'))],
  ])('a crash inside a file’s move, %s, is finished by the next start', async (_when, crashing) => {
    await expect(moveAssistantFolders(deps(undefined, crashing))).rejects.toThrow('crash')
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
    expect(os.files.readdirSync(claudeDir(newHome()), { recursive: true }).filter((f) => String(f).endsWith('.centralu-moving'))).toEqual([])
  })

  it('a crash between a file’s copy and its source’s delete leaves both; the next start keeps one', async () => {
    write(join(claudeDir(newHome()), 'assistant-ext.jsonl'), '{"n":1}\n{"n":2}\n')
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
  })

  it('of two copies where a run appended to one, keeps the longer, wherever it is', async () => {
    write(join(claudeDir(newHome()), 'assistant-ext.jsonl'), '{"n":1}\n')
    write(join(claudeDir(newHome()), 'memory', 'MEMORY.md'), 'remember more')
    const out = await moveAssistantFolders(deps())
    expect(out).toMatchObject({ kind: 'moved', notices: [] })
    expect(state()).toEqual({ ...moved(), memoryNew: 'remember more' })
  })

  it('keeps both of two copies that differ, and tells the person', async () => {
    write(join(claudeDir(newHome()), 'assistant-ext.jsonl'), '{"n":1}\n{"other":true}\n')
    const out = await moveAssistantFolders(deps())
    expect(out.kind).toBe('moved')
    if (out.kind !== 'moved') return
    expect(out.notices.map((n) => n.body)).toEqual([
      `Moving the Assistant’s folder, Centralu found two copies of a Claude Code record that differ, so it kept both: ${join(claudeDir(oldHome()), 'assistant-ext.jsonl')} and ${join(claudeDir(newHome()), 'assistant-ext.jsonl')}.`,
    ])
    expect(state()).toEqual({ ...moved(), claudeOld: '{"n":1}\n{"n":2}\n', claudeNew: '{"n":1}\n{"other":true}\n', claudeOldDir: true })
  })

  it('while an OpenCode of the person’s runs, moves the rest; OpenCode’s rows move at a start after it closed', async () => {
    running = true
    const out = await moveAssistantFolders(deps())
    expect(out).toEqual({
      kind: 'blocked',
      reasons: ['OpenCode: close OpenCode to finish the folder move'],
      notices: [{
        body: 'Centralu moved the Assistant’s folders to their new names; only OpenCode’s conversations in them wait: close OpenCode to finish the folder move. Centralu moves them at its next start.',
        key: 'folder-move:waits:OpenCode|close OpenCode to finish the folder move',
        untilMoved: true,
      }],
    })
    expect(state()).toEqual({ ...moved(), dataFolders: ['assistant', 'assistant-agents', JOURNAL], opencode: before().opencode })
    running = false
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(false)
  })

  it('moves nothing when a new folder already holds files', async () => {
    write(join(newHome(), 'stray.txt'), 'x')
    const before = state()
    const out = await moveAssistantFolders(deps())
    expect(out).toMatchObject({ kind: 'blocked', reasons: [`both ${oldHome()} and ${newHome()} hold files`] })
    expect(state()).toEqual(before)
  })

  it('puts the first folder back when the second cannot be renamed, and moves nothing else', async () => {
    const before = state()
    const failing = { ...os, files: { ...os.files, renameSync: (from: string, to: string) => {
      if (from.endsWith('orchestrator-agents')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      os.files.renameSync(from, to)
    } } }
    const out = await moveAssistantFolders({ ...deps(), os: failing })
    expect(out).toMatchObject({ kind: 'blocked', reasons: [`${join(data, 'orchestrator-agents')} could not be renamed (EBUSY: resource busy or locked)`] })
    expect(state()).toEqual(before)
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(false)
  })

  it('OpenCode’s rows wait alone when its db has no folder column where it is looked for', async () => {
    const db = os.sqlite.open(ocDb())
    db.exec(`DROP TABLE session; CREATE TABLE session (id TEXT PRIMARY KEY, path TEXT)`)
    db.close()
    const out = await moveAssistantFolders(deps())
    expect(out).toMatchObject({ kind: 'blocked', reasons: [`OpenCode: its db (${ocDb()}) has no session folders where this Centralu looks for them`] })
    expect(os.files.existsSync(newHome())).toBe(true)
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(true)
  })

  it('OpenCode’s rows wait alone when it cannot tell whether OpenCode runs', async () => {
    const out = await moveAssistantFolders({ ...deps(), tools: [openCodeRecords(os, ocDb(), () => Promise.reject(new Error('tasklist timed out')))] })
    expect(out).toMatchObject({ kind: 'blocked', reasons: ['OpenCode: could not tell whether OpenCode runs (tasklist timed out)'] })
    expect(ocRows()).toEqual(before().opencode)
    expect(os.files.existsSync(newHome())).toBe(true)
  })

  it('renames into an empty folder of the new name', async () => {
    os.files.mkdirSync(newHome())
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
  })

  it('a tool that starts running after the folders moved waits alone, with sessions in folders that are there', async () => {
    await expect(moveAssistantFolders(deps((s) => {
      if (s === 'tool:Claude Code') throw new Error('crash')
    }))).rejects.toThrow('crash')
    running = true
    const out = await moveAssistantFolders(deps())
    expect(out).toMatchObject({ kind: 'blocked', reasons: ['OpenCode: close OpenCode to finish the folder move'] })
    if (out.kind !== 'blocked') return
    expect(out.notices.map((n) => n.body)).toEqual([
      'Centralu moved the Assistant’s folders to their new names; only OpenCode’s conversations in them wait: close OpenCode to finish the folder move. Centralu moves them at its next start.',
    ])
    expect(state()).toEqual({ ...moved(), dataFolders: ['assistant', 'assistant-agents', JOURNAL], opencode: before().opencode })
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(true)
    running = false
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
  })

  it('a tool whose step fails leaves the folders and the store moved together, and the next start finishes', async () => {
    const failing = { ...deps(), tools: [...deps().tools.slice(0, 2), { ...deps().tools[2]!, run: () => Promise.reject(new Error('disk full')) }] }
    await expect(moveAssistantFolders(failing)).rejects.toThrow('disk full')
    expect(state()).toEqual({ ...moved(), dataFolders: ['assistant', 'assistant-agents', JOURNAL], opencode: before().opencode })
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
  })

  /** Forms of a path under the old folder that name the same place: a doubled separator, a `.`, and on Windows `\\?\` */
  const forms = () => [
    ['doubled', `${data}${sep}${sep}orchestrator${sep}doubled`, join(newHome(), 'doubled')],
    ['dot', `${data}${sep}.${sep}orchestrator${sep}dot`, join(newHome(), 'dot')],
    ...(sep === '\\' ? [['verbatim', `\\\\?\\${oldHome()}\\verbatim`, join(newHome(), 'verbatim')]] : []),
  ]

  it('moves a folder named in another form of the old one to the same place under the new one', async () => {
    for (const [id, from] of forms()) {
      store.sessions.upsertSession(session(id!, 'claude'))
      store.sessions.setSessionCwd(id!, from!)
      write(cursorMeta(`form-${id}`), JSON.stringify({ cwd: from }))
    }
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    for (const [id, , to] of forms()) {
      expect(store.sessions.sessionCwd(id!), id).toBe(to)
      expect(read(cursorMeta(`form-${id}`)), id).toBe(`${JSON.stringify({ cwd: to })}\n`)
    }
  })

  it('moves a folder recorded through a link to the data folder, by its real place', async () => {
    // The store, Cursor and OpenCode name the data folder through a link (macOS: `/var` for `/private/var`); the host is given its real path
    const linked = join(root, 'linked')
    os.files.symlinkSync(data, linked, sep === '\\' ? 'junction' : 'dir')
    const through = (p: string) => join(linked, os.paths.path.relative(data, p))
    store.sessions.setSessionCwd('child', through(oldChild()))
    write(cursorMeta('c1'), JSON.stringify({ schemaVersion: 1, cwd: through(oldChild()), title: 'kept' }))
    const db = os.sqlite.open(ocDb())
    db.prepare(`UPDATE session SET directory = ? WHERE id = 'o1'`).run(slash(through(oldChild())))
    db.close()
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(store.sessions.sessionCwd('child')).toBe(newChild())
    expect(state().cursor[0]).toBe(moved().cursor[0])
    expect(ocRows()).toEqual(moved().opencode)
  })

  it('a session folder the store move leaves at an old folder stops the move, and the journal stays for the next start', async () => {
    const stuck = { ...deps(), store: { ...deps().store, moveFolders: () => {} } }
    await expect(moveAssistantFolders(stuck)).rejects.toThrow('2 session folder(s) still name the old folders')
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(true)
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
  })

  it('moves OpenCode’s session.path with its directory', async () => {
    const db = os.sqlite.open(ocDb())
    db.exec(`ALTER TABLE session ADD COLUMN path TEXT; UPDATE session SET path = directory`)
    db.close()
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    const after = os.sqlite.open(ocDb(), { readonly: true })
    try {
      expect(after.prepare<[], { id: string; path: string }>(`SELECT id, path FROM session ORDER BY id`).all()).toEqual(moved().opencode.map((r) => ({ id: r.id, path: r.directory })))
    } finally {
      after.close()
    }
  })

  it('a block’s notice and a stop’s are taken back once a move finishes', async () => {
    write(join(newHome(), 'stray.txt'), 'x')
    const out = await moveAssistantFolders(deps())
    expect(out.kind === 'blocked' && out.notices.map((n) => n.untilMoved)).toEqual([true])
    expect(stoppedNotice('disk full').untilMoved).toBe(true)
  })

  const commands = (name: string) => [{ name, description: '', argumentHint: '' }]

  it('keeps the command cache already at the new folder, and drops the old row', async () => {
    store.settings.saveCommands('claude', oldHome(), commands('/old'))
    store.settings.saveCommands('claude', newHome(), commands('/new'))
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect([store.settings.loadCommands('claude', newHome()), store.settings.loadCommands('claude', oldHome())]).toEqual([commands('/new'), null])
  })

  it('moves the command cache of a folder under the old one', async () => {
    store.settings.saveCommands('claude', oldHome(), commands('/one'))
    store.settings.saveCommands('claude', join(root, 'project'), commands('/two'))
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect([store.settings.loadCommands('claude', newHome()), store.settings.loadCommands('claude', oldHome())]).toEqual([commands('/one'), null])
    expect(store.settings.loadCommands('claude', join(root, 'project'))).toEqual(commands('/two'))
  })

  it('a copy that does not match its source stops the move before it takes the name, and the source stays', async () => {
    const corrupting: Os = { ...os, files: { ...os.files, copyFileSync: (from: string, to: string) => {
      os.files.copyFileSync(from, to)
      if (from.endsWith('assistant-ext.jsonl')) os.files.writeFileSync(to, '{"n":1}\n{"n":3}\n')
    } } }
    await expect(moveAssistantFolders(deps(undefined, corrupting))).rejects.toThrow('does not match')
    expect(read(join(claudeDir(oldHome()), 'assistant-ext.jsonl'))).toBe('{"n":1}\n{"n":2}\n')
    expect(read(join(claudeDir(newHome()), 'assistant-ext.jsonl'))).toBe(null)
  })

  it('a Cursor record that does not read back as written stops the move, and the record stays as it was', async () => {
    const corrupting: Os = { ...os, files: { ...os.files, readFileSync: ((file: string, o?: unknown) => {
      const text = os.files.readFileSync(file, o as 'utf8')
      return file.endsWith('meta.json.centralu-moving') ? `${text} ` : text
    }) as Os['files']['readFileSync'] } }
    const original = read(cursorMeta('c1'))
    await expect(moveAssistantFolders(deps(undefined, corrupting))).rejects.toThrow('does not read back as written')
    expect(read(cursorMeta('c1'))).toBe(original)
  })

  it('an OpenCode update that leaves a row at the old folder stops the move', async () => {
    const db = os.sqlite.open(ocDb())
    db.exec(`CREATE TRIGGER keep AFTER UPDATE ON session BEGIN UPDATE session SET directory = OLD.directory WHERE id = NEW.id; END`)
    db.close()
    await expect(moveAssistantFolders(deps())).rejects.toThrow('still names the old folders')
  })

  it('moves nothing when a folder’s Claude Code name would be too long to find', async () => {
    const long = join(oldHome(), 'x'.repeat(220))
    store.sessions.upsertSession(session('long', 'claude'))
    store.sessions.setSessionCwd('long', long)
    const before = state()
    const out = await moveAssistantFolders(deps())
    expect(out).toMatchObject({ kind: 'blocked', reasons: [`Claude Code: the folder ${long} has a name too long to find its conversations by`] })
    expect(state()).toEqual(before)
  })

  it('leaves a folder a link in the old key folder leads to', async () => {
    const outside = join(root, 'outside')
    os.files.mkdirSync(join(outside, 'empty'), { recursive: true })
    os.files.symlinkSync(outside, join(claudeDir(oldHome()), 'link'), sep === '\\' ? 'junction' : 'dir')
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(os.files.existsSync(join(outside, 'empty'))).toBe(true)
  })

  it('a journal cut short by a crash is not left in place: the start after it moves', async () => {
    const cut: Os = { ...os, files: { ...os.files, renameSync: (a: string, b: string) => {
      if (a.endsWith(`${JOURNAL}.centralu-moving`)) throw new Error('crash')
      os.files.renameSync(a, b)
    } } }
    await expect(moveAssistantFolders(deps(undefined, cut))).rejects.toThrow('crash')
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(false)
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
  })
})

describe('the notices of a wait, once the move finished', () => {
  it('are taken back; any other notice stays', () => {
    const w = world()
    w.mail.notice(PERSON, { body: 'waits', facts: { folderMove: true }, dedupeKey: 'folder-move:waits:x' })
    w.mail.notice(PERSON, { body: 'both kept', facts: {}, dedupeKey: 'folder-move:diverged:x' })
    let told = 0
    withdrawFolderMoveNotices(w.records, () => told++)
    expect(w.records.pendingFor(PERSON, w.clock.t + 60_000).map((p) => p.message.body)).toEqual(['both kept'])
    expect(told).toBe(1)
    withdrawFolderMoveNotices(w.records, () => told++)
    expect(told).toBe(1)
  })
})

/** The OpenCode rows as seeded, before any move */
const before = () => ({
  opencode: [
    { id: 'o1', directory: slash(oldChild()) },
    { id: 'o2', directory: slash(join(root, 'project')) },
    { id: 'o3', directory: slash(`${oldHome()}-lookalike`) },
  ],
})

describe('one file to its new place, compared a block at a time', () => {
  const BLOCK = 1 << 16
  const bytes = (n: number, last = 0) => {
    const b = new Uint8Array(n).fill(7)
    if (n > 0) b[n - 1] = last
    return b
  }
  const put = (name: string, b: Uint8Array) => {
    const p = join(root, name)
    os.files.writeFileSync(p, b)
    return p
  }

  it.each([
    ['the same bytes at exactly one block', BLOCK, 7, BLOCK, 7, 'same', BLOCK],
    ['the old one byte past one block: the longer kept', BLOCK + 1, 7, BLOCK, 7, 'longer kept', BLOCK + 1],
    ['the new one byte past one block: the longer, already there, kept', BLOCK, 7, BLOCK + 1, 7, 'longer kept', BLOCK + 1],
    ['a difference in the second block: both kept', BLOCK + 5, 9, BLOCK + 5, 3, 'diverged', BLOCK + 5],
  ] as const)('%s', (_name, fromLen, fromLast, toLen, toLast, result, kept) => {
    const from = put('from.bin', bytes(fromLen, fromLast))
    const to = put('to.bin', bytes(toLen, toLast))
    expect(moveFile(os, from, to)).toBe(result)
    expect(os.files.readFileSync(to).length).toBe(kept)
    expect(os.files.existsSync(from)).toBe(result === 'diverged')
  })
})

describe('whether an OpenCode runs', () => {
  const listing = (stdout: string, windows: boolean): Os => ({
    ...os,
    paths: { ...os.paths, path: windows ? os.paths.path.win32 : os.paths.path.posix },
    processes: { ...os.processes, run: async () => ({ code: 0, signal: null, stdout: Buffer.from(stdout), stderr: Buffer.from('') }) },
  })
  const lines = (...l: string[]) => l.map((x) => `${x}\r\n`).join('')

  it('reads tasklist on Windows', async () => {
    const node = '"node.exe","10","Console","1","1 K"'
    expect(await openCodeRunning(listing(lines(node, '"opencode.exe","11","Console","1","1 K"'), true))).toBe(true)
    expect(await openCodeRunning(listing(lines(node), true))).toBe(false)
  })

  it('fails when the process list cannot be read', async () => {
    const failing: Os = { ...os, processes: { ...os.processes, run: async () => ({ code: 1, signal: null, stdout: Buffer.from(''), stderr: Buffer.from('denied') }) } }
    await expect(openCodeRunning(failing)).rejects.toThrow('could not list the processes (exit 1)')
  })

  it('reads ps elsewhere, by the program’s name alone', async () => {
    expect(await openCodeRunning(listing(lines('/usr/bin/node', '/Applications/OpenCode.app/Contents/MacOS/opencode-cli'), false))).toBe(true)
    expect(await openCodeRunning(listing(lines('/opt/homebrew/bin/opencode'), false))).toBe(true)
    expect(await openCodeRunning(listing(lines('/usr/bin/opencoder', '/usr/bin/node'), false))).toBe(false)
  })
})


describe('the folder a path was in before the move', () => {
  it('is the old name of a renamed folder, and none for any other', () => {
    const data = join(os.env.temp, 'data')
    expect(folderBeforeMove(join(data, 'assistant'), os, data)).toBe(join(data, 'orchestrator'))
    expect(folderBeforeMove(join(data, 'assistant-agents', 'x'), os, data)).toBe(join(data, 'orchestrator-agents', 'x'))
    expect(folderBeforeMove(join(data, 'assistant-other'), os, data)).toBe(null)
    expect(folderBeforeMove(join(data, 'project'), os, data)).toBe(null)
  })
})
