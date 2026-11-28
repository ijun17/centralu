import type { Os } from '../os/port.js'
import { errorMessage } from '@cc/protocol'

/**
 * The folder move of the Assistant's rename (#2532, docs/plans/assistant-rename.md "The folder move"): the data folders
 * `orchestrator` and `orchestrator-agents` take their new names, with what each agent tool keeps of a conversation by its
 * folder and the sessions' folders in the store. It runs once, at the host's start under the data folder's lock, before
 * any session is restored.
 *
 * Every step is safe to run again: a journal (`folder-move.json`) says a move started, and a start that finds it runs
 * the steps again, each finding what is already done. Nothing is changed before every tool says its records can move
 * (`ToolRecords.plan`); a tool that cannot blocks the whole move, which then waits for the next start.
 */
export const RENAMED_FOLDERS = [
  ['orchestrator', 'assistant'],
  ['orchestrator-agents', 'assistant-agents'],
] as const

export const JOURNAL = 'folder-move.json'

/** One folder, old and new: a renamed data folder, or one session's folder inside it */
export type FolderPair = { from: string; to: string }

/** What one tool's records need: the renamed data folders, and every session folder inside them */
export type ToolMoveInput = { readonly prefixes: readonly FolderPair[]; readonly folders: readonly FolderPair[] }

/** What the person is told in the Inbox; `key` keeps it from being told twice */
export type MoveNotice = { body: string; key: string }

/** What an agent tool keeps of a conversation by its folder, and how it moves (`folder-move-tools.ts`) */
export interface ToolRecords {
  readonly name: string
  /** The plan's lines for this tool, and why its records cannot move now (null when they can) */
  plan(input: ToolMoveInput): Promise<{ lines: string[]; blocked: string | null }>
  /** Moves them; run again after a crash at any point, it finds what is done */
  run(input: ToolMoveInput, notice: (n: MoveNotice) => void): Promise<void>
}

/** The store's part: the sessions' folders */
export interface SessionFolders {
  /** Every session folder (any session, the trash's too) at or inside `root` */
  foldersUnder(root: string): string[]
  /** Moves every session folder, and the paths each session touched, from each `from` to its `to`, in one transaction */
  moveFolders(prefixes: readonly FolderPair[]): void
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

export type MoveStep = 'journal' | 'folders' | `tool:${string}` | 'store' | 'done'

export type MoveOutcome =
  | { kind: 'none' }
  | { kind: 'planned'; lines: string[]; blocked: string[] }
  | { kind: 'moved'; lines: string[]; notices: MoveNotice[] }
  | { kind: 'blocked'; reasons: string[]; notices: MoveNotice[] }

/** The notice of a move that could not run; one per set of reasons */
function blockedNotice(reasons: readonly string[], started: boolean): MoveNotice {
  const what = started ? 'A move of the Assistant’s folders that started is not finished' : 'Centralu has not moved the Assistant’s folders to their new names yet'
  const tail = started ? 'Centralu finishes it at its next start.' : 'Nothing was moved; Centralu tries again at its next start.'
  return { body: `${what}: ${reasons.join('; ')}. ${tail}`, key: `folder-move:blocked:${reasons.join('|')}` }
}

/**
 * Moves the Assistant's folders, or with `dryRun` says what it would do and touches nothing. `none`: nothing is left to
 * move (the folders have their new names and no journal is there)
 */
export async function moveAssistantFolders(deps: FolderMoveDeps, opts: { dryRun?: boolean } = {}): Promise<MoveOutcome> {
  const { os, dataDir, store, tools, log } = deps
  const { join } = os.paths.path
  const at = deps.at ?? (() => {})
  const journal = join(dataDir, JOURNAL)
  const started = os.files.existsSync(journal)
  const prefixes = RENAMED_FOLDERS.map(([from, to]) => ({ from: join(dataDir, from), to: join(dataDir, to) }))
  const pending = prefixes.filter((p) => isFolder(os, p.from))
  const folders = prefixes.flatMap((p) => store.foldersUnder(p.from).map((f) => ({ from: f, to: p.to + f.slice(p.from.length) })))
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
  for (const tool of tools) {
    const plan = await tool.plan(input)
    lines.push(...plan.lines.map((l) => `${tool.name}: ${l}`))
    if (plan.blocked !== null) blocked.push(`${tool.name}: ${plan.blocked}`)
  }
  if (opts.dryRun) return { kind: 'planned', lines, blocked }
  if (blocked.length > 0) {
    for (const r of blocked) log(`[folder-move] not moved: ${r}`)
    return { kind: 'blocked', reasons: blocked, notices: [blockedNotice(blocked, started)] }
  }

  at('journal')
  if (!started) writeJournal(os, journal, prefixes)
  at('folders')
  const renamed = renameFolders(os, pending)
  if (renamed !== null) {
    log(`[folder-move] not moved: ${renamed}`)
    if (!started) os.files.unlinkSync(journal)
    return { kind: 'blocked', reasons: [renamed], notices: [blockedNotice([renamed], started)] }
  }
  const notices: MoveNotice[] = []
  for (const tool of tools) {
    at(`tool:${tool.name}`)
    await tool.run(input, (n) => notices.push(n))
  }
  at('store')
  store.moveFolders(prefixes)
  at('done')
  os.files.unlinkSync(journal)
  for (const l of lines) log(`[folder-move] ${l}`)
  return { kind: 'moved', lines, notices }
}

function isFolder(os: Os, path: string): boolean {
  return os.files.statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

function writeJournal(os: Os, path: string, prefixes: readonly FolderPair[]): void {
  const fd = os.files.openSync(path, 'w')
  try {
    os.files.writeSync(fd, `${JSON.stringify({ v: 1, prefixes })}\n`)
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
