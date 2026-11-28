import { errorMessage } from '@cc/protocol'
import { z } from 'zod'
import type { Os } from '../os/port.js'
import type { FolderPair, MoveNotice, ToolMoveInput, ToolRecords } from '../adapters/folder-records.js'
import type { AgentAdapter } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { dataRoot } from '../data-dir.js'
import { realOs } from '../os/real.js'

/**
 * The folder move of the Assistant's rename (#2532, docs/plans/assistant-rename.md "The folder move"): the data folders
 * `orchestrator` and `orchestrator-agents` take their new names, with the sessions' folders in the store and what each
 * agent tool keeps of a conversation by its folder. It runs once, at the host's start under the data folder's lock,
 * before any session is restored.
 *
 * Nothing changes before every tool says its records can move (`ToolRecords.plan`). A journal (`folder-move.json`)
 * records the session folders first; a start that finds it runs the steps again, each finding what is already done.
 */
export const RENAMED_FOLDERS = [
  ['orchestrator', 'assistant'],
  ['orchestrator-agents', 'assistant-agents'],
] as const

export const JOURNAL = 'folder-move.json'

/** The store's part: the sessions' folders */
export interface SessionFolders {
  /** Every session's folder, any session (the trash's too) */
  readonly allFolders: () => string[]
  /** Each session folder and touched path that `moved` gives a new place, moved there, in one transaction */
  readonly moveFolders: (moved: (path: string) => string | null) => void
}

export type FolderMoveDeps = {
  os: Os
  dataDir: string
  store: SessionFolders
  tools: readonly ToolRecords[]
  log: (line: string) => void
  /** Called before each step; a test throws here to stop the move as a crash would */
  at?: (step: MoveStep) => void
}

export type MoveStep = 'journal' | 'folders' | 'store' | `tool:${string}` | 'done'

export type MoveOutcome =
  | { kind: 'none' }
  | { kind: 'planned'; lines: string[]; blocked: string[] }
  | { kind: 'moved'; lines: string[]; notices: MoveNotice[] }
  | { kind: 'blocked'; reasons: string[]; notices: MoveNotice[] }

/** The notice of a move that could not run, or not to its end; one per set of reasons */
function blockedNotice(reasons: readonly string[], started: boolean): MoveNotice {
  const what = started
    ? 'Centralu moved the Assistant’s folders to their new names, but not yet every tool’s records of them'
    : 'Centralu has not moved the Assistant’s folders to their new names yet'
  const tail = started ? 'It finishes at its next start.' : 'Nothing was moved; Centralu tries again at its next start.'
  return { body: `${what}: ${reasons.join('; ')}. ${tail}`, key: `folder-move:blocked:${reasons.join('|')}` }
}

/** The notice of a move a failure stopped; the journal, when it got that far, lets the next start go on */
export function stoppedNotice(reason: string): MoveNotice {
  return {
    body: `Centralu could not finish moving the Assistant’s folders to their new names: ${reason}. It tries again at its next start.`,
    key: `folder-move:stopped:${reason}`,
  }
}

/**
 * Moves the Assistant's folders, or with `dryRun` says what it would do and touches nothing. `none`: nothing is left to
 * move. The data folders and the store's folders move together, before any tool's records: a tool whose step fails or
 * waits leaves sessions in folders that are there, and its records wait for the next start, which the journal tells
 */
export async function moveAssistantFolders(deps: FolderMoveDeps, opts: { dryRun?: boolean } = {}): Promise<MoveOutcome> {
  const { os, dataDir, store, tools, log } = deps
  const join = (...parts: string[]) => os.paths.path.join(...parts)
  const at = deps.at ?? (() => {})
  const journal = join(dataDir, JOURNAL)
  const prefixes = RENAMED_FOLDERS.map(([from, to]) => ({ from: join(dataDir, from), to: join(dataDir, to) }))
  const moved = (path: string): string | null => {
    for (const p of prefixes) if (os.paths.inside(p.from, path)) return p.to + path.slice(p.from.length)
    return null
  }
  const journalled = readJournal(os, journal)
  const started = journalled !== null
  const pending = prefixes.filter((p) => isFolder(os, p.from))
  const folders =
    journalled ??
    store.allFolders().flatMap((from) => {
      const to = moved(from)
      return to === null ? [] : [{ from, to }]
    })
  if (!started && pending.length === 0 && folders.length === 0) return { kind: 'none' }

  const input: ToolMoveInput = { prefixes, folders }
  const lines: string[] = []
  const blocked: string[] = []
  for (const p of pending) {
    if (!isFolder(os, p.to)) lines.push(`rename ${p.from} to ${p.to}`)
    else if (os.files.readdirSync(p.to).length === 0) lines.push(`rename ${p.from} to ${p.to}, in place of the empty folder there`)
    else blocked.push(`both ${p.from} and ${p.to} hold files`)
  }
  if (folders.length > 0) lines.push(`store: ${folders.length} session folder(s) to their new names`)
  const waiting = new Set<string>()
  for (const tool of tools) {
    const plan = await tool.plan(input)
    lines.push(...plan.lines.map((l) => `${tool.name}: ${l}`))
    if (plan.blocked === null) continue
    blocked.push(`${tool.name}: ${plan.blocked}`)
    waiting.add(tool.name)
  }
  if (opts.dryRun) return { kind: 'planned', lines, blocked }
  // Before anything moved, any reason stops it all; once a move started, a tool that cannot go on waits on its own
  if (blocked.length > 0 && (!started || blocked.length > waiting.size)) {
    for (const r of blocked) log(`[folder-move] not moved: ${r}`)
    return { kind: 'blocked', reasons: blocked, notices: [blockedNotice(blocked, started)] }
  }

  at('journal')
  if (!started) writeJournal(os, journal, folders)
  at('folders')
  const renamed = renameFolders(os, pending)
  if (renamed !== null) {
    log(`[folder-move] not moved: ${renamed}`)
    if (!started) os.files.unlinkSync(journal)
    return { kind: 'blocked', reasons: [renamed], notices: [blockedNotice([renamed], false)] }
  }
  at('store')
  store.moveFolders(moved)
  const notices: MoveNotice[] = []
  for (const tool of tools) {
    if (waiting.has(tool.name)) continue
    at(`tool:${tool.name}`)
    await tool.run(input, (n) => notices.push(n))
  }
  for (const l of lines) log(`[folder-move] ${l}`)
  if (waiting.size > 0) {
    for (const r of blocked) log(`[folder-move] waits: ${r}`)
    return { kind: 'blocked', reasons: blocked, notices: [...notices, blockedNotice(blocked, true)] }
  }
  at('done')
  os.files.unlinkSync(journal)
  return { kind: 'moved', lines, notices }
}

function isFolder(os: Os, path: string): boolean {
  return os.files.statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

const Journal = z.object({ v: z.literal(1), folders: z.array(z.object({ from: z.string(), to: z.string() })) })

/** The session folders a started move recorded, or null when no move started */
function readJournal(os: Os, path: string): FolderPair[] | null {
  if (!os.files.existsSync(path)) return null
  const read = Journal.safeParse(JSON.parse(os.files.readFileSync(path, 'utf8')))
  if (!read.success) throw new Error(`${path} is not a folder-move journal this Centralu reads`)
  return read.data.folders
}

/** Records the session folders before anything moves, so a start after a crash moves the same ones */
function writeJournal(os: Os, path: string, folders: readonly FolderPair[]): void {
  const fd = os.files.openSync(path, 'w')
  try {
    os.files.writeSync(fd, `${JSON.stringify({ v: 1, folders })}\n`)
    os.files.fsyncSync(fd)
  } finally {
    os.files.closeSync(fd)
  }
}

/**
 * Renames the data folders still under their old names; a folder rename is one step on one volume. A failure (on Windows,
 * a process still working in the folder) puts back what this call renamed and answers why; null when all moved
 */
function renameFolders(os: Os, pending: readonly FolderPair[]): string | null {
  const done: FolderPair[] = []
  for (const p of pending) {
    try {
      if (isFolder(os, p.to)) os.files.rmdirSync(p.to)
      os.files.renameSync(p.from, p.to)
      done.push(p)
    } catch (e) {
      for (const d of done.reverse()) os.files.renameSync(d.to, d.from)
      return `${p.from} could not be renamed (${errorMessage(e)})`
    }
  }
  return null
}

/** The move as the host runs it: this data folder, the stores of the tools whose adapters keep records by folder, the host's log */
export function assistantFolderMove(store: Store, adapters: Iterable<AgentAdapter>, os: Os = realOs()): FolderMoveDeps {
  return {
    os,
    dataDir: dataRoot(),
    store: { allFolders: () => store.sessions.allFolders(), moveFolders: (moved) => store.sessions.moveFolders(moved) },
    tools: [...adapters].flatMap((a) => (a.folderRecords ? [a.folderRecords()] : [])),
    log: (line) => console.error(line),
  }
}
