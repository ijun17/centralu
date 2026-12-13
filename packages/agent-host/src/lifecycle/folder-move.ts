import { errorMessage } from '@cc/protocol'
import { z } from 'zod'
import type { Os } from '../os/port.js'
import { writeChecked, type FolderPair, type MoveNotice, type ToolMoveInput, type ToolRecords } from '../adapters/folder-records.js'
import type { AgentAdapter } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import type { MailStore } from '../dev-services/store/mailbox.js'
import { dataRoot } from '../data-dir.js'
import { realOs } from '../os/real.js'

export const RENAMED_FOLDERS = [
  ['orchestrator', 'assistant'],
  ['orchestrator-agents', 'assistant-agents'],
] as const

export const JOURNAL = 'folder-move.json'

export interface SessionFolders {
  readonly allFolders: () => string[]
  readonly moveFolders: (moved: (path: string) => string | null) => void
}

export type FolderMoveDeps = {
  os: Os
  dataDir: string
  store: SessionFolders
  tools: readonly ToolRecords[]
  log: (line: string) => void
  at?: (step: MoveStep) => void
}

export type MoveStep = 'journal' | 'folders' | 'store' | `tool:${string}` | 'done'

export type MoveOutcome =
  | { kind: 'none' }
  | { kind: 'planned'; lines: string[]; blocked: string[] }
  | { kind: 'moved'; lines: string[]; notices: MoveNotice[] }
  | { kind: 'blocked'; reasons: string[]; notices: MoveNotice[] }

function blockedNotice(reasons: readonly string[]): MoveNotice {
  return {
    body: `Centralu has not moved the Assistant’s folders to their new names yet: ${reasons.join('; ')}. Nothing was moved; Centralu tries again at its next start.`,
    key: `folder-move:blocked:${reasons.join('|')}`,
    untilMoved: true,
  }
}

function waitingNotice(waiting: ReadonlyMap<string, string>): MoveNotice {
  const names = [...waiting.keys()].map((n) => `${n}’s`).join(' and ')
  const why = [...waiting.values()].join('; ')
  return {
    body: `Centralu moved the Assistant’s folders to their new names; only ${names} conversations in them wait: ${why}. Centralu moves them at its next start.`,
    key: `folder-move:waits:${[...waiting].flat().join('|')}`,
    untilMoved: true,
  }
}

export function stoppedNotice(reason: string): MoveNotice {
  return {
    body: `Centralu could not finish moving the Assistant’s folders to their new names: ${reason}. It tries again at its next start.`,
    key: `folder-move:stopped:${reason}`,
    untilMoved: true,
  }
}

export async function moveAssistantFolders(deps: FolderMoveDeps, opts: { dryRun?: boolean } = {}): Promise<MoveOutcome> {
  const { os, dataDir, store, tools, log } = deps
  const join = (...parts: string[]) => os.paths.path.join(...parts)
  const at = deps.at ?? (() => {})
  const journal = join(dataDir, JOURNAL)
  const prefixes = RENAMED_FOLDERS.map(([from, to]) => ({ from: join(dataDir, from), to: join(dataDir, to) }))
  const moved = (path: string): string | null => {
    for (const p of prefixes) {
      const to = os.paths.retarget(path, p) ?? os.paths.retarget(realPlace(os, path), { from: realPlace(os, p.from), to: p.to })
      if (to !== null) return to
    }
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

  const input: ToolMoveInput = { folders, moved }
  const lines: string[] = []
  const blocked: string[] = []
  for (const p of pending) {
    if (!isFolder(os, p.to)) lines.push(`rename ${p.from} to ${p.to}`)
    else if (os.files.readdirSync(p.to).length === 0) lines.push(`rename ${p.from} to ${p.to}, in place of the empty folder there`)
    else blocked.push(`both ${p.from} and ${p.to} hold files`)
  }
  if (folders.length > 0) lines.push(`store: ${folders.length} session folder(s) to their new names`)
  const waiting = new Map<string, string>()
  for (const tool of tools) {
    const plan = await tool.plan(input)
    lines.push(...plan.lines.map((l) => `${tool.name}: ${l}`))
    if (plan.blocked === null) continue
    if (plan.waitsAlone || started) waiting.set(tool.name, plan.blocked)
    else blocked.push(`${tool.name}: ${plan.blocked}`)
  }
  const waits = [...waiting].map(([name, why]) => `${name}: ${why}`)
  if (opts.dryRun) return { kind: 'planned', lines, blocked: [...blocked, ...waits] }
  if (blocked.length > 0) {
    const reasons = [...blocked, ...waits]
    for (const r of reasons) log(`[folder-move] not moved: ${r}`)
    return { kind: 'blocked', reasons, notices: [blockedNotice(reasons)] }
  }

  at('journal')
  if (!started) writeChecked(os, journal, `${JSON.stringify({ v: 1, folders })}\n`)
  at('folders')
  const renamed = renameFolders(os, pending)
  if (renamed !== null) {
    log(`[folder-move] not moved: ${renamed}`)
    if (!started) os.files.unlinkSync(journal)
    return { kind: 'blocked', reasons: [renamed], notices: [blockedNotice([renamed])] }
  }
  at('store')
  store.moveFolders(moved)
  const left = store.allFolders().filter((f) => moved(f) !== null)
  if (left.length > 0) throw new Error(`${left.length} session folder(s) still name the old folders: ${left.join(', ')}`)
  const notices: MoveNotice[] = []
  for (const tool of tools) {
    if (waiting.has(tool.name)) continue
    at(`tool:${tool.name}`)
    await tool.run(input, (n) => notices.push(n))
  }
  for (const l of lines) log(`[folder-move] ${l}`)
  if (waiting.size > 0) {
    for (const r of waits) log(`[folder-move] waits: ${r}`)
    return { kind: 'blocked', reasons: waits, notices: [...notices, waitingNotice(waiting)] }
  }
  at('done')
  os.files.unlinkSync(journal)
  return { kind: 'moved', lines, notices }
}

function realPlace(os: Os, path: string): string {
  const p = os.paths.path
  const rest: string[] = []
  for (let at = path; ; at = p.dirname(at)) {
    if (os.files.existsSync(at)) return p.join(os.files.realpathSync(at), ...rest)
    if (p.dirname(at) === at) return path
    rest.unshift(p.basename(at))
  }
}

export function folderBeforeMove(path: string, os: Os = realOs(), dataDir: string = dataRoot()): string | null {
  for (const [from, to] of RENAMED_FOLDERS) {
    const before = os.paths.retarget(path, { from: os.paths.path.join(dataDir, to), to: os.paths.path.join(dataDir, from) })
    if (before !== null) return before
  }
  return null
}

function isFolder(os: Os, path: string): boolean {
  return os.files.statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

const Journal = z.object({ v: z.literal(1), folders: z.array(z.object({ from: z.string(), to: z.string() })) })

function readJournal(os: Os, path: string): FolderPair[] | null {
  if (!os.files.existsSync(path)) return null
  const read = Journal.safeParse(JSON.parse(os.files.readFileSync(path, 'utf8')))
  if (!read.success) throw new Error(`${path} is not a folder-move journal this Centralu reads`)
  return read.data.folders
}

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

export function assistantFolderMove(store: Store, adapters: Iterable<AgentAdapter>, os: Os = realOs()): FolderMoveDeps {
  return {
    os,
    dataDir: dataRoot(),
    store: { allFolders: () => store.sessions.allFolders(), moveFolders: (moved) => store.sessions.moveFolders(moved) },
    tools: [...adapters].flatMap((a) => (a.folderRecords ? [a.folderRecords()] : [])),
    log: (line) => console.error(line),
  }
}

export function withdrawFolderMoveNotices(records: MailStore, changed: () => void): void {
  const rows = records.transaction(() => {
    const gone = records.delivery.undeliveredNotices('$.folderMove', null)
    if (gone.length) records.messages.deleteRows(gone.map(({ row }) => ({ messageId: row.messageId, recipient: row.recipient })))
    return gone.length
  })
  if (rows > 0) changed()
}
