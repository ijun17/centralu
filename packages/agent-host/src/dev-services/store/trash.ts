import { oneRow } from './rows.js'
import type Database from 'better-sqlite3'
import type { SessionInfo } from '@cc/protocol'
import { type SessionRecords } from './sessions.js'
import type { MailMessages } from './mailbox.js'
import { asObj, filled, finite } from '../../kernel/json-value.js'
import { parseJson } from '../../kernel/json.js'
import { SESSION_SETTING_OF } from './settings.js'
import { HUB_SELF_KEY } from './store-keys.js'
import { placeKey } from './projects.js'
import { STAMP_AHEAD_WINDOW_MS, stampAfter } from './archive-stamp.js'
import type { ProjectRootsSignal } from './projects.js'
import { HELD_BYTES, inSlices, sizeInSlices, SLICE, turnForOthers } from './in-slices.js'

export type TrashRecord = {
  projectId: string | null
  projectName: string | null
  projectPath: string | null
  removeExternal: boolean
  removeWorktree: boolean
}

type HeldSize = { messages: number; bytes: number }
type SeqRange = { firstSeq: number | null; lastSeq: number | null }

export type TrashedRow = HeldSize & {
  id: string
  name: string
  tool: string
  deletedAt: number
  conversation: string | null
  isAssistant: boolean
  record: TrashRecord
  worktree: { path: string; branch: string } | null
}

function parseTrashRecord(json: string | null): TrashRecord {
  const r: Partial<Record<keyof TrashRecord, unknown>> = asObj(parseJson(json))
  return {
    projectId: filled(r.projectId),
    projectName: filled(r.projectName),
    projectPath: filled(r.projectPath),
    removeExternal: r.removeExternal === true,
    removeWorktree: r.removeWorktree === true,
  }
}

function keptSize(json: string | null, range: SeqRange): HeldSize | null {
  const r: Partial<Record<keyof (HeldSize & SeqRange), unknown>> = asObj(parseJson(json))
  const messages = finite(r.messages)
  const bytes = finite(r.bytes)
  const sameRows = (r.firstSeq ?? null) === range.firstSeq && (r.lastSeq ?? null) === range.lastSeq
  return sameRows && messages !== undefined && bytes !== undefined ? { messages, bytes } : null
}

const CONVERSATION_GOES = `CASE WHEN json_valid(trash) THEN json_extract(trash, '$.removeExternal') IS 1 ELSE 0 END`
const SEQ_RANGE = `(SELECT MIN(seq) FROM messages WHERE session_id = s.id) as firstSeq, (SELECT MAX(seq) FROM messages WHERE session_id = s.id) as lastSeq`
const CONVERSATION = { table: 'messages', held: HELD_BYTES, where: 'session_id = ?', order: ['seq'] } as const
const SUBAGENT_STEPS = { table: 'subagent_messages', held: HELD_BYTES, where: 'session_id = ?', order: ['parent_call_id', 'seq'] } as const

export class TrashRecords {
  constructor(
    private readonly db: Database.Database,
    private readonly sessions: SessionRecords,
    private readonly mailbox: Pick<MailMessages, 'purgeParty'>,
    private readonly roots: ProjectRootsSignal,
  ) {}

  private nextDeletedAt(): number {
    const now = Date.now()
    const { last } = oneRow(
      this.db
        .prepare<unknown[], { last: number | null }>(`SELECT MAX(deleted_at) as last FROM sessions WHERE deleted_at < ?`)
        .get(now + STAMP_AHEAD_WINDOW_MS),
    )
    return stampAfter(last, now)
  }

  async trashSession(sessionId: string, record: TrashRecord, chunk = SLICE): Promise<boolean> {
    if (!this.moveToTrash(sessionId, record)) return false
    await this.dropTrashedIndex(sessionId, chunk)
    return true
  }

  moveToTrash(sessionId: string, record: TrashRecord): boolean {
    return this.db.transaction((): boolean => {
      const moved = this.db
        .prepare(`UPDATE sessions SET deleted_at = ?, trash = ?, project_id = NULL WHERE id = ? AND deleted_at IS NULL`)
        .run(this.nextDeletedAt(), JSON.stringify(record), sessionId).changes
      if (moved === 0) return false
      this.db.prepare(`DELETE FROM grid_layout WHERE session_id = ?`).run(sessionId)
      return true
    })()
  }

  keepSharedConversations(): void {
    const kept = `SELECT k.tool, named.value FROM sessions k, json_each(json_array(k.external_id, k.imported_from)) named WHERE k.deleted_at IS NOT NULL AND NOT ${CONVERSATION_GOES}`
    this.db.prepare(`UPDATE sessions SET trash = json_set(trash, '$.removeExternal', json('false')) WHERE ${CONVERSATION_GOES} AND (tool, COALESCE(external_id, imported_from)) IN (${kept})`).run()
  }

  async dropTrashedIndex(sessionId: string, chunk = SLICE): Promise<void> {
    const dropFts = this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`)
    await this.measure(sessionId, chunk, (row) => dropFts.run(row.rowid))
  }

  async purgeSession(sessionId: string, chunk = SLICE): Promise<boolean> {
    if (!this.isTrashed(sessionId)) return false
    const pick = this.db.prepare<unknown[], { rowid: number }>(`SELECT rowid FROM messages WHERE session_id = ? ORDER BY seq LIMIT ?`)
    const dropFts = this.db.prepare(`DELETE FROM messages_fts WHERE rowid = ?`)
    const dropMsg = this.db.prepare(`DELETE FROM messages WHERE rowid = ?`)
    const pickSub = this.db.prepare<unknown[], { rowid: number }>(`SELECT rowid FROM subagent_messages WHERE session_id = ? LIMIT ?`)
    const dropSize = this.db.prepare(`UPDATE sessions SET trash = json_remove(trash, '$.bytes') WHERE id = ? AND json_valid(trash)`)
    const dropSub = this.db.prepare(`DELETE FROM subagent_messages WHERE rowid = ?`)
    await inSlices(this.db, () => {
      const rows = pick.all(sessionId, chunk)
      for (const { rowid } of rows) {
        dropFts.run(rowid)
        dropMsg.run(rowid)
      }
      if (rows.length === chunk) return false
      const subs = pickSub.all(sessionId, chunk)
      dropSize.run(sessionId)
      for (const { rowid } of subs) dropSub.run(rowid)
      if (subs.length === chunk) return false
      this.db.prepare(`DELETE FROM approval_rules WHERE session_id = ?`).run(sessionId)
      this.db.prepare(`DELETE FROM commit_sessions WHERE session_id = ?`).run(sessionId)
      this.db.prepare(`UPDATE miniapp_runs SET session_id = NULL WHERE session_id = ?`).run(sessionId)
      this.db.prepare(`UPDATE miniapp_runs SET caller_session_id = NULL WHERE caller_session_id = ?`).run(sessionId)
      const host = this.db.prepare<[string], { value: string }>(`SELECT value FROM app_settings WHERE key = ?`).get(HUB_SELF_KEY)?.value
      if (host) {
        const address = `session:${host}/${sessionId}`
        this.mailbox.purgeParty(address)
      }
      this.db.prepare(`DELETE FROM mail_turns WHERE session_id = ?`).run(sessionId)
      this.db.prepare(`DELETE FROM app_settings WHERE ${SESSION_SETTING_OF}`).run({ sessionId })
      this.db.prepare(`DELETE FROM usage_buckets WHERE session_id = ?`).run(sessionId)
      this.db.prepare(`DELETE FROM sessions WHERE id = ? AND deleted_at IS NOT NULL`).run(sessionId)
      return true
    })
    return true
  }

  isTrashed(sessionId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM sessions WHERE id = ? AND deleted_at IS NOT NULL`).get(sessionId)
  }

  trashedIds(): Set<string> {
    const rows = this.db.prepare<unknown[], { id: string }>(`SELECT id FROM sessions WHERE deleted_at IS NOT NULL`).all()
    return new Set(rows.map((r) => r.id))
  }

  trashedSession(sessionId: string): { session: SessionInfo; record: TrashRecord; deletedAt: number } | null {
    const session = this.sessions.readSessions(`s.id = ? AND s.deleted_at IS NOT NULL`, sessionId)[0]
    if (!session) return null
    const row = oneRow(
      this.db
        .prepare<unknown[], { deletedAt: number; trash: string | null }>(`SELECT deleted_at as deletedAt, trash FROM sessions WHERE id = ?`)
        .get(sessionId),
    )
    return { session, record: parseTrashRecord(row.trash), deletedAt: row.deletedAt }
  }

  trashedNames(prefix = ''): { id: string; name: string }[] {
    return this.db
      .prepare<[string, string], { id: string; name: string }>(`SELECT id, name FROM sessions WHERE deleted_at IS NOT NULL AND substr(lower(id), 1, length(?)) = ? ORDER BY deleted_at DESC, rowid DESC`)
      .all(prefix, prefix)
  }

  async listTrash(slice = SLICE): Promise<TrashedRow[]> {
    const measured = new Map<string, HeldSize>()
    for (;;) {
      const rows = this.trashedRows()
      const sized = rows.flatMap(({ size, ...row }) => {
        const held = size ?? measured.get(row.id)
        return held ? [{ ...row, ...held }] : []
      })
      if (sized.length === rows.length) return sized
      for (const { id, size } of rows) {
        if (size) continue
        measured.set(id, await this.measuredOnce(id, slice))
        await turnForOthers()
      }
    }
  }

  private readonly measuring = new Map<string, Promise<HeldSize>>()

  private measuredOnce(sessionId: string, slice: number): Promise<HeldSize> {
    const running = this.measuring.get(sessionId)
    if (running) return running
    const started = this.measure(sessionId, slice).finally(() => this.measuring.delete(sessionId))
    this.measuring.set(sessionId, started)
    return started
  }

  private async measure(sessionId: string, slice: number, each?: (row: { rowid: number }) => void): Promise<HeldSize> {
    const range = this.db.prepare<unknown[], SeqRange>(`SELECT ${SEQ_RANGE} FROM sessions s WHERE s.id = ?`).get(sessionId)
    const conversation = await sizeInSlices(this.db, CONVERSATION, sessionId, slice, each)
    const steps = await sizeInSlices(this.db, SUBAGENT_STEPS, sessionId, slice)
    const size: HeldSize = { messages: conversation.rows, bytes: conversation.bytes + steps.bytes }
    this.db.prepare(`UPDATE sessions SET trash = json_patch(trash, ?) WHERE id = ? AND json_valid(trash)`).run(JSON.stringify({ ...size, ...range }), sessionId)
    return size
  }

  private trashedRows(): (Omit<TrashedRow, keyof HeldSize> & { size: HeldSize | null })[] {
    const rows = this.db
      .prepare<unknown[], (Pick<TrashedRow, 'id' | 'name' | 'tool' | 'deletedAt' | 'conversation'> & SeqRange & {
      isAssistant: number
      trash: string | null
      worktreePath: string | null
      worktreeBranch: string | null
    })>(
        `SELECT s.id, s.name, s.tool, s.deleted_at as deletedAt, s.trash as trash, s.is_assistant as isAssistant,
                s.worktree_path as worktreePath, s.worktree_branch as worktreeBranch,
                COALESCE(s.external_id, s.imported_from) as conversation, ${SEQ_RANGE}
         FROM sessions s
         WHERE s.deleted_at IS NOT NULL
         /* archivings no longer tie (nextDeletedAt); rows archived before that did, and newest created first is the best guess left */
         ORDER BY s.deleted_at DESC, s.rowid DESC`,
      )
      .all()
    return rows.map(({ trash, firstSeq, lastSeq, worktreePath, worktreeBranch, isAssistant, ...r }) => ({
      ...r,
      isAssistant: !!isAssistant,
      record: parseTrashRecord(trash),
      size: keptSize(trash, { firstSeq, lastSeq }),
      worktree: worktreePath ? { path: worktreePath, branch: worktreeBranch ?? '' } : null,
    }))
  }

  deleteProject(projectId: string): void {
    const tx = this.db.transaction(() => {
      const project = this.db.prepare<unknown[], { name: string; path: string }>(`SELECT name, path FROM projects WHERE id = ?`).get(projectId)
      const record: TrashRecord = {
        projectId,
        projectName: project?.name ?? null,
        projectPath: project?.path ?? null,
        removeExternal: false,
        removeWorktree: false,
      }
      const left = this.db.prepare<unknown[], {
        id: string
      }>(`SELECT id FROM sessions WHERE project_id = ? AND deleted_at IS NULL ORDER BY sidebar_order, created_at, rowid`).all(projectId)
      const first = this.nextDeletedAt()
      for (const [i, { id }] of left.entries()) {
        this.db.prepare(`DELETE FROM messages_fts WHERE rowid IN (SELECT rowid FROM messages WHERE session_id = ?)`).run(id)
        this.db
          .prepare(`UPDATE sessions SET deleted_at = ?, trash = ?, project_id = NULL WHERE id = ? AND deleted_at IS NULL`)
          .run(first + left.length - 1 - i, JSON.stringify(record), id)
        this.db.prepare(`DELETE FROM grid_layout WHERE session_id = ?`).run(id)
      }
      this.keepSharedConversations()
      this.db.prepare(`DELETE FROM grid_layout WHERE kind = 'app' AND project_id = ?`).run(projectId)
      this.db
        .prepare(
          `/* includes the archive: a rule of a session in the archive stays with it */
           DELETE FROM approval_rules WHERE project_id = ? AND (session_id IS NULL OR session_id NOT IN (SELECT id FROM sessions))`,
        )
        .run(projectId)
      this.db
        .prepare(
          `/* includes the archive: a commit link of a session in the archive stays with it */
           DELETE FROM commit_sessions WHERE project_id = ? AND session_id NOT IN (SELECT id FROM sessions)`,
        )
        .run(projectId)
      this.db
        .prepare(
          `/* includes the archive: a run of a session in the archive stays with it */
           DELETE FROM miniapp_runs WHERE project_id = ?
             AND (session_id IS NULL OR session_id NOT IN (SELECT id FROM sessions))
             AND (caller_session_id IS NULL OR caller_session_id NOT IN (SELECT id FROM sessions))`,
        )
        .run(projectId)
      this.db.prepare(`DELETE FROM miniapp_run_failures WHERE project_id = ? AND run_id NOT IN (SELECT id FROM miniapp_runs)`).run(projectId)
      this.db.prepare(`DELETE FROM app_permissions WHERE project_id = ?`).run(projectId)
      this.db.prepare(`DELETE FROM app_settings WHERE key = ?`).run(`agent_instructions:${projectId}`)
      this.db.prepare(`DELETE FROM app_settings WHERE key = ?`).run(placeKey(projectId))
      this.db.prepare(`DELETE FROM projects WHERE id = ?`).run(projectId)
    })
    tx()
    this.roots.committed()
  }
}
