/**
 * The folder move of the Assistant's rename (#2532, lifecycle/folder-move.ts): real files in a folder of the test's own,
 * a real store and a real OpenCode-shaped db; a crash is a throw at a step boundary, and the next start finishes the move.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { JOURNAL, moveAssistantFolders, type FolderMoveDeps, type MoveStep } from './folder-move.js'
import { claudeKey, claudeRecords } from '../adapters/claude/folder-records.js'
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
  store.sessions.setTouchedPaths('child', [join(oldChild(), 'notes.md'), join(root, 'elsewhere.md')])
  store.sessions.upsertSession(session('other', 'claude'))
  store.sessions.setSessionCwd('other', join(root, 'project'))
  write(join(claudeDir(oldHome()), 'assistant-ext.jsonl'), '{"n":1}\n{"n":2}\n')
  write(join(claudeDir(oldHome()), 'memory', 'MEMORY.md'), 'remember')
  write(join(claudeDir(join(root, 'project')), 'other-ext.jsonl'), 'not moved')
  write(cursorMeta('c1'), JSON.stringify({ schemaVersion: 1, cwd: oldChild(), title: 'kept' }))
  write(cursorMeta('c2'), JSON.stringify({ schemaVersion: 1, cwd: join(root, 'project') }))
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
    store: { foldersUnder: (r) => store.sessions.foldersUnder(r, sep), moveFolders: (p) => store.sessions.moveFolders(p, sep) },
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
  cwds: ['assistant', 'child', 'other'].map((id) => store.sessions.sessionCwd(id)),
  touched: store.sessions.getTouchedPaths('child'),
  claudeOld: read(join(claudeDir(oldHome()), 'assistant-ext.jsonl')),
  claudeNew: read(join(claudeDir(newHome()), 'assistant-ext.jsonl')),
  memoryNew: read(join(claudeDir(newHome()), 'memory', 'MEMORY.md')),
  claudeOther: read(join(claudeDir(join(root, 'project')), 'other-ext.jsonl')),
  cursor: [read(cursorMeta('c1')), read(cursorMeta('c2'))],
  opencode: ocRows(),
  childFile: read(join(newChild(), 'notes.md')) ?? read(join(oldChild(), 'notes.md')),
})

/** The state a finished move leaves */
const moved = () => ({
  dataFolders: ['assistant', 'assistant-agents'],
  cwds: [newHome(), newChild(), join(root, 'project')],
  touched: [join(newChild(), 'notes.md'), join(root, 'elsewhere.md')],
  claudeOld: null,
  claudeNew: '{"n":1}\n{"n":2}\n',
  memoryNew: 'remember',
  claudeOther: 'not moved',
  cursor: [`${JSON.stringify({ schemaVersion: 1, cwd: newChild(), title: 'kept' })}\n`, JSON.stringify({ schemaVersion: 1, cwd: join(root, 'project') })],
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

  const steps: MoveStep[] = ['journal', 'folders', 'tool:Claude Code', 'tool:Cursor', 'tool:OpenCode', 'store', 'done']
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
    expect(state()).toEqual({ ...moved(), claudeOld: '{"n":1}\n{"n":2}\n', claudeNew: '{"n":1}\n{"other":true}\n' })
  })

  it('moves nothing while an OpenCode of the person’s runs, says so, and moves at a start after it closed', async () => {
    running = true
    const before = state()
    const out = await moveAssistantFolders(deps())
    expect(out).toEqual({
      kind: 'blocked',
      reasons: ['OpenCode: close OpenCode to finish the folder move'],
      notices: [{
        body: 'Centralu has not moved the Assistant’s folders to their new names yet: OpenCode: close OpenCode to finish the folder move. Nothing was moved; Centralu tries again at its next start.',
        key: 'folder-move:blocked:OpenCode: close OpenCode to finish the folder move',
      }],
    })
    expect(state()).toEqual(before)
    expect(os.files.existsSync(join(data, JOURNAL))).toBe(false)
    running = false
    expect((await moveAssistantFolders(deps())).kind).toBe('moved')
    expect(state()).toEqual(moved())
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

  it('moves nothing when OpenCode’s db has no folder column where it is looked for', async () => {
    const db = os.sqlite.open(ocDb())
    db.exec(`DROP TABLE session; CREATE TABLE session (id TEXT PRIMARY KEY, path TEXT)`)
    db.close()
    const out = await moveAssistantFolders(deps())
    expect(out).toMatchObject({ kind: 'blocked', reasons: [`OpenCode: its db (${ocDb()}) has no session folders where this Centralu looks for them`] })
    expect(os.files.existsSync(oldHome())).toBe(true)
  })
})

describe('whether an OpenCode of the person’s runs', () => {
  const listing = (stdout: string, windows: boolean): Os => ({
    ...os,
    paths: { ...os.paths, path: windows ? os.paths.path.win32 : os.paths.path.posix },
    processes: { ...os.processes, run: async () => ({ code: 0, signal: null, stdout: Buffer.from(stdout), stderr: Buffer.from('') }) },
  })

  const lines = (...l: string[]) => l.map((x) => `${x}\r\n`).join('')

  it('reads tasklist on Windows, where no owner mark can be read: any OpenCode counts', async () => {
    const node = '"node.exe","10","Console","1","1 K"'
    expect(await openCodeRunning(listing(lines(node, '"opencode.exe","11","Console","1","1 K"'), true), 'mine', async () => new Map())).toBe(true)
    expect(await openCodeRunning(listing(lines(node), true), 'mine', async () => new Map())).toBe(false)
  })

  it('reads ps elsewhere, and leaves out one this data folder’s host started', async () => {
    const out = lines('  10 /usr/bin/node', '  11 /opt/homebrew/bin/opencode', '  12 /Applications/OpenCode.app/Contents/MacOS/opencode-cli')
    const ours = new Map([[11, 'mine'], [12, 'mine']])
    expect(await openCodeRunning(listing(out, false), 'mine', async () => ours)).toBe(false)
    expect(await openCodeRunning(listing(out, false), 'mine', async () => new Map([[11, 'mine']]))).toBe(true)
    expect(await openCodeRunning(listing(lines('  10 /usr/bin/opencoder'), false), 'mine', async () => new Map())).toBe(false)
  })
})
