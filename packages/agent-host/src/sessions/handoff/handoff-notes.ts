import type { SessionArchive, SessionRemote } from '../sub-modules.js'
import type { SessionCore, SessionTable } from '../session-core.js'
import { handoffNotePath, sweepHandoffNotes, writeHandoffNote } from './handoff-note-files.js'
import { noteSeat } from '../session-facts.js'
import { asObj } from '../../kernel/json-value.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { agentLook, errorMessage, isAssistantKind, liveBackgroundTasks } from '@cc/protocol'
import type { RecordChild, SessionTexts } from '../session-texts.js'

export type HandoffNotesHost = Pick<SessionCore, 'meta' | 'store'> & Pick<SessionTable, 'sessionOf'> & { readonly sessionTexts: SessionTexts }

export type HandoffNotesOwn = {
  readonly archive: Pick<SessionArchive, 'trash'>
  readonly remote: Pick<SessionRemote, 'remoteAgents'>
}

export class HandoffNotes {
  constructor(
    private readonly host: HandoffNotesHost,
    private readonly own: () => HandoffNotesOwn,
  ) {}

  handoffHeir(sessionId: string): string | null {
    try {
      return this.host.store.handoffs.liveHeir(sessionId, (id) => this.host.meta.has(id) && !this.own().archive.trash.trashing.has(id))
    } catch (e) {
      console.error(`[agent-host] no handoff heir read for ${sessionId.slice(0, 8)}: ${errorMessage(e)}`)
      return null
    }
  }

  async sweepOrphanHandoffNotes(seat?: string): Promise<void> {
    await sweepHandoffNotes(() => {
      const trashed = this.host.store.trash.trashedIds()
      const predecessors = this.host.store.handoffs.handoffPredecessors()
      return (owner) => this.host.meta.has(owner) || trashed.has(owner) || predecessors.has(owner)
    }, seat)
  }

  private lineageOf(sessionId: string): string[] {
    try {
      return [sessionId, ...this.host.store.handoffs.lineage(sessionId)]
    } catch (e) {
      console.error(`[agent-host] no handoff lineage read for ${sessionId.slice(0, 8)}: ${errorMessage(e)}`)
      return []
    }
  }

  async exportHandoffRecord(sessionId: string, toTool: string): Promise<{ text: string; path: string }> {
    const m = this.host.sessionOf(sessionId)
    const seat = noteSeat(m.projectId, isAssistantKind(m.kind))
    if (!seat) throw rpcError('Only project sessions and the Assistant can hand off')
    const rows = this.host.store.messages.loadMessages(sessionId, 1_000_000)
    let previousNote: string | null = null
    for (const r of rows) {
      const p = asObj(r.payload)
      if (r.kind !== 'marker' || p.type !== 'handoff' || typeof p.fromSessionId !== 'string' || !p.fromSessionId) continue
      try {
        previousNote = handoffNotePath(seat, p.fromSessionId)
      } catch {
        previousNote = null
      }
    }
    const here = [...this.host.meta.values()].filter((s) => s.id !== sessionId && (s.askedBy === sessionId || s.parentSessionId === sessionId))
    const children: RecordChild[] = [...here, ...this.own().remote.remoteAgents.childrenOf(sessionId)]
      .map((s) => {
        const look = agentLook(s)
        return { id: s.id, name: s.name, state: look === 'waiting' ? 'waiting for the person' : look }
      })
    const background = liveBackgroundTasks(m.backgroundTasks ?? []).map((t) => ({ id: t.id, kind: t.kind, description: t.description, ...(t.timer ? { timer: true } : {}) }))
    const text = this.host.sessionTexts.handoffRecord({ name: m.name, tool: m.tool, toTool, rows, previousNote, lineage: this.host.sessionTexts.lineage(this.lineageOf(sessionId)), children, background })
    return { text, path: await writeHandoffNote(seat, sessionId, text) }
  }
}
