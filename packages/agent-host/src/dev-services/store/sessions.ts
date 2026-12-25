import type Database from 'better-sqlite3'
import type { SessionInfo } from '@cc/protocol'
import { Interruption as InterruptionSchema, readPreset, sessionLiveDefaults, stopOfReadNumbered, isAssistantKind, ASSISTANT_KIND, TurnBy } from '@cc/protocol'
import { z } from 'zod'
import { readJson, readJsonList } from '../../kernel/json.js'

export class SessionRecords {
  constructor(private readonly db: Database.Database) {}

  upsertSession(s: SessionInfo): void {
    this.db
      .prepare(
        `INSERT INTO sessions (id, project_id, tool, external_id, name, auto_named, state, is_assistant, waiting_since, created_at, model, effort, verbosity, service_tier, permission_preset, imported_from, worktree_path, worktree_branch, worktree_base, parent_session_id, scope_session_ids, role_append, miniapp_id, asked_by_session_id, forked_from_session_id, context_used, context_window, context_exactness, interruption, level, starred, turn_by, turn_by_seq)
         VALUES (@id, @projectId, @tool, @externalId, @name, @autoNamed, @state, @isAssistant, @waitingSince, @createdAt, @model, @effort, @verbosity, @serviceTier, @permissionPreset, @importedFrom, @worktreePath, @worktreeBranch, @worktreeBase, @parentSessionId, @scopeSessionIds, @roleAppend, @appId, @askedBy, @forkedFrom, @contextUsed, @contextWindow, @contextExactness, @interruption, @level, @starred, @turnBy, (SELECT COALESCE(MAX(seq), 0) FROM messages WHERE session_id = @id))
         ON CONFLICT(id) DO UPDATE SET
           tool = excluded.tool,
           external_id = excluded.external_id, name = excluded.name, auto_named = excluded.auto_named,
           state = excluded.state,
           is_assistant = excluded.is_assistant,
           waiting_since = excluded.waiting_since, model = excluded.model, effort = excluded.effort,
           verbosity = excluded.verbosity,
           service_tier = excluded.service_tier,
           permission_preset = excluded.permission_preset, imported_from = excluded.imported_from,
           worktree_path = excluded.worktree_path, worktree_branch = excluded.worktree_branch,
           worktree_base = excluded.worktree_base,
           parent_session_id = excluded.parent_session_id,
           scope_session_ids = excluded.scope_session_ids,
           role_append = excluded.role_append,
           miniapp_id = excluded.miniapp_id,
           asked_by_session_id = excluded.asked_by_session_id,
           forked_from_session_id = excluded.forked_from_session_id,
           context_used = excluded.context_used, context_window = excluded.context_window,
           context_exactness = excluded.context_exactness,
           interruption = excluded.interruption,
           starred = excluded.starred,
           turn_by = excluded.turn_by, turn_by_seq = excluded.turn_by_seq`,
      )
      .run({
        ...s,
        autoNamed: s.autoNamed ? 1 : 0,
        isAssistant: isAssistantKind(s.kind) ? 1 : 0,
        effort: s.effort ?? null,
        verbosity: s.verbosity ?? null,
        serviceTier: s.serviceTier ?? null,
        importedFrom: s.importedFrom ?? null,
        worktreePath: s.worktree?.path ?? null,
        worktreeBranch: s.worktree?.branch ?? null,
        worktreeBase: s.worktree?.base ?? null,
        parentSessionId: s.parentSessionId ?? null,
        scopeSessionIds: s.scopeSessionIds ? JSON.stringify(s.scopeSessionIds) : null,
        roleAppend: s.roleAppend ?? null,
        appId: s.appId ?? null,
        askedBy: s.askedBy ?? null,
        forkedFrom: s.forkedFrom ?? null,
        contextUsed: s.context?.used ?? null,
        contextWindow: s.context?.window ?? null,
        contextExactness: s.context?.exactness ?? null,
        interruption: s.interruption && s.interruption.reason !== 'reconnecting' ? JSON.stringify(s.interruption) : null,
        level: s.level ?? null,
        starred: s.starred ? 1 : 0,
        turnBy: s.turnBy ?? null,
      })
  }

  setSessionOrder(orderedIds: readonly string[]): void {
    const stmt = this.db.prepare(`UPDATE sessions SET sidebar_order = ? WHERE id = ?`)
    this.db.transaction(() => orderedIds.forEach((id, i) => stmt.run(i, id)))()
  }

  assistantId(): string | null {
    const row = this.db
      .prepare<unknown[], { id: string }>(
        `SELECT id FROM sessions WHERE is_assistant = 1 AND project_id IS NULL AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get()
    return row?.id ?? null
  }

  listSessions(): SessionInfo[] {
    return this.readSessions(`s.deleted_at IS NULL`)
  }

  readSessions(where: string, ...params: unknown[]): SessionInfo[] {
    const rows = this.db
      .prepare<unknown[], (Omit<SessionInfo, 'autoNamed' | 'worktree' | 'kind'> & {
      autoNamed: number
      isAssistant: number
      worktreePath: string | null
      worktreeBranch: string | null
      worktreeBase: string | null
      contextUsed: number | null
      contextWindow: number | null
      contextExactness: string | null
      scopeSessionIdsJson: string | null
      interruptionJson: string | null
      levelValue: unknown
      starredValue: number
      turnByValue: unknown
      turnBySeq: number | null
    })>(
        `SELECT s.id, s.project_id as projectId, s.tool, s.external_id as externalId, s.name,
                s.auto_named as autoNamed, s.state, s.is_assistant as isAssistant,
                s.last_read_seq as lastReadSeq,
                s.waiting_since as waitingSince, s.created_at as createdAt,
                s.model, s.effort, s.verbosity, s.service_tier as serviceTier, s.permission_preset as permissionPreset, s.imported_from as importedFrom,
                s.worktree_path as worktreePath, s.worktree_branch as worktreeBranch,
                s.worktree_base as worktreeBase,
                s.parent_session_id as parentSessionId,
                s.scope_session_ids as scopeSessionIdsJson, s.role_append as roleAppend, s.miniapp_id as appId,
                s.asked_by_session_id as askedBy,
                s.forked_from_session_id as forkedFrom,
                s.context_used as contextUsed, s.context_window as contextWindow,
                s.context_exactness as contextExactness,
                s.interruption as interruptionJson,
                s.level as levelValue, s.starred as starredValue, s.turn_by as turnByValue, s.turn_by_seq as turnBySeq,
                COALESCE((SELECT MAX(seq) FROM messages m WHERE m.session_id = s.id), 0) as lastSeq
         FROM sessions s WHERE ${where} ORDER BY s.sidebar_order, s.created_at`,
      )
      .all(...params)
    return rows.map(
      ({
        worktreePath,
        worktreeBranch,
        worktreeBase,
        contextUsed,
        contextWindow,
        contextExactness,
        isAssistant,
        scopeSessionIdsJson,
        interruptionJson,
        levelValue,
        starredValue,
        turnByValue,
        turnBySeq,
        lastReadSeq,
        ...r
      }) => ({
        ...r,
        level: typeof levelValue === 'number' && Number.isSafeInteger(levelValue) && levelValue >= 1 ? levelValue : null,
        starred: starredValue === 1,
        permissionPreset: readPreset(r.permissionPreset),
        autoNamed: !!r.autoNamed,
        kind: isAssistant
          ? ASSISTANT_KIND
          : scopeSessionIdsJson
            ? ('coordinator' as const)
            : ('worker' as const),
        scopeSessionIds: scopeSessionIdsJson ? readJsonList(scopeSessionIdsJson, z.string()) : null,
        live: false,
        worktree: worktreePath
          ? {
              path: worktreePath,
              branch: worktreeBranch ?? '',
              ...(worktreeBase ? { base: worktreeBase } : {}),
            }
          : null,
        ...sessionLiveDefaults(),
        context:
          contextUsed !== null && contextWindow !== null
            ? {
                used: contextUsed,
                window: contextWindow,
                exactness: contextExactness === 'exact' ? ('exact' as const) : ('estimate' as const),
              }
            : null,
        interruption: stopOfReadNumbered({ state: r.state, lastSeq: r.lastSeq, lastReadSeq, interruption: readJson(interruptionJson, InterruptionSchema.nullable(), null) }),
        turnBy: turnBySeq === r.lastSeq ? (TurnBy.safeParse(turnByValue).data ?? null) : null,
      }),
    )
  }

  sessionCwd(sessionId: string): string | null {
    const row = this.db.prepare<unknown[], { cwd: string | null }>(`SELECT cwd FROM sessions WHERE id = ?`).get(sessionId)
    return row?.cwd ?? null
  }

  setSessionCwd(sessionId: string, cwd: string): void {
    this.db.prepare(`UPDATE sessions SET cwd = ? WHERE id = ?`).run(cwd, sessionId)
  }

  allFolders(): string[] {
    return this.db.prepare<[], { cwd: string }>(`SELECT DISTINCT cwd FROM sessions /* includes the archive: an archived session's folder is read there */ WHERE cwd IS NOT NULL`).all().map((r) => r.cwd)
  }

  folders(): { id: string; cwd: string | null; worktree: string | null }[] {
    return this.db.prepare<[], { id: string; cwd: string | null; worktree: string | null }>(`SELECT id, cwd, worktree_path AS worktree FROM sessions /* includes the archive: an archived session keeps its worktree */`).all()
  }

  moveFolders(moved: (path: string) => string | null): void {
    this.db.transaction(() => {
      const rows = this.db.prepare<[], { id: string; cwd: string | null; p: string }>(`SELECT id, cwd, touched_paths AS p FROM sessions /* includes the archive: an archived session's folder is read there */`).all()
      for (const { id, cwd, p } of rows) {
        const to = cwd === null ? null : moved(cwd)
        if (to !== null) this.setSessionCwd(id, to)
        const paths = readJsonList(p, z.string())
        const next = paths.map((x) => moved(x) ?? x)
        if (next.some((x, i) => x !== paths[i])) this.setTouchedPaths(id, next)
      }
      for (const { cwd } of this.db.prepare<[], { cwd: string }>(`SELECT DISTINCT cwd FROM command_cache`).all()) {
        const to = moved(cwd)
        if (to === null) continue
        this.db.prepare(`UPDATE OR IGNORE command_cache SET cwd = ? WHERE cwd = ?`).run(to, cwd)
        this.db.prepare(`DELETE FROM command_cache WHERE cwd = ?`).run(cwd)
      }
    })()
  }

  setTouchedPaths(sessionId: string, paths: string[]): void {
    this.db
      .prepare(`UPDATE sessions SET touched_paths = ? WHERE id = ?`)
      .run(JSON.stringify(paths), sessionId)
  }

  getTouchedPaths(sessionId: string): string[] {
    const row = this.db.prepare<unknown[], { p: string }>(`SELECT touched_paths as p FROM sessions WHERE id = ?`).get(sessionId)
    return readJsonList(row?.p, z.string())
  }

  recordCommit(projectId: string, sha: string, sessionId: string): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO commit_sessions (project_id, sha, session_id, ts) VALUES (?, ?, ?, ?)`)
      .run(projectId, sha, sessionId, Date.now())
  }

  commitSessions(projectId: string): { sha: string; sessionId: string }[] {
    return this.db
      .prepare<unknown[], { sha: string; sessionId: string }>(`SELECT sha, session_id AS sessionId FROM commit_sessions WHERE project_id = ?`)
      .all(projectId)
  }
}
