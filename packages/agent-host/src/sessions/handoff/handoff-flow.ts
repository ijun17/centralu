import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import type { SessionStarts } from '../port.js'
import type { SessionAccess } from '../session-access.js'
import type { SessionArchive, SessionAssistant } from '../sub-modules.js'
import type { SessionHandoff } from './port.js'
import type { SessionLayout } from '../session-layout.js'
import type { SessionSettings } from '../session-settings.js'
import type { ToolQueries } from '../tool-queries.js'
import type { ToolRegistry } from '../tool-registry.js'
import { ASSISTANT_KIND, busyWith, errorMessage, HANDOFF_FROM_ELSEWHERE, handoffBar, handoffOpening, heirSettings, usableDefaults, type SessionInfo, type ToolDefaults, type ToolName } from '@cc/protocol'
import type { SessionTexts } from '../session-texts.js'
import { isAssistantRow } from '../session-facts.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { SessionCore, SessionTable } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'
import type { HandoffChildren } from './handoff-children.js'
import { assistantHome } from '../../data-dir.js'
import { startingHub } from '../../links/starting-hub.js'
import { loggedHandoffRefusal, type HandoffRefused, type HandoffResult } from './handoff-refusal.js'

export type HandoffFlowHost = Pick<SessionCore, 'emit' | 'meta' | 'store'> & Pick<SessionTable, 'sessionOf'> & { readonly sessionTexts: Pick<SessionTexts, 'assistantFrom' | 'handoffRefused'> }

export type HandoffFlowOwn = {
  readonly access: Pick<SessionAccess, 'heirFolder'>
  readonly archive: Pick<SessionArchive, 'star' | 'trash'>
  readonly assistantSlot: Pick<SessionAssistant, 'assistantPeek' | 'roleFollows'>
  readonly handoffs: Pick<SessionHandoff, 'handoffNotes'>
  readonly layout: Pick<SessionLayout, 'handedOff'>
  readonly sessionSettings: Pick<SessionSettings, 'rename'>
  readonly starts: Pick<SessionStarts, 'createSession'>
  readonly toolQueries: Pick<ToolQueries, 'listModels'>
  readonly toolRegistry: Pick<ToolRegistry, 'heirTool' | 'toolProblem'>
}

type ReplaceHow = { assistant: boolean; keeps: boolean; deleteOld: boolean; personsPick: boolean }

const RESET: ReplaceHow = { assistant: true, keeps: false, deleteOld: true, personsPick: false }

export class HandoffFlow {
  private readonly running = new Set<string>()

  constructor(
    private readonly host: HandoffFlowHost,
    private readonly own: () => HandoffFlowOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail'>,
    private readonly children: Pick<HandoffChildren, 'moveChildren'>,
  ) {}

  private refusal(target: SessionInfo, assistant = false): HandoffRefused | null {
    const name = target.name
    if (this.running.has(target.id)) return { why: 'running', name }
    const why = assistant ? null : handoffBar(target)
    return why && { why, name }
  }

  private assistantRefusal(callerId: string | null, target: SessionInfo): HandoffRefused | null {
    if (target.id === callerId) return { why: 'self' }
    const refused = this.refusal(target)
    if (refused) return refused
    const name = target.name
    const busy = busyWith(target)
    if (busy === 'background') return { why: 'background', name }
    if (busy !== null) {
      const why = busy === 'question' || busy === 'approval' ? busy : target.state
      return { why: 'midTurn', sessionId: target.id, name, busy: why }
    }
    return null
  }

  async handoff(
    callerId: string | null,
    target: SessionInfo,
    opts: { tool?: ToolName; instructions?: string },
  ): Promise<HandoffResult> {
    const tool = opts.tool ?? this.own().toolRegistry.heirTool(target)
    const instructions = opts.instructions?.trim() || undefined
    const refused = this.assistantRefusal(callerId, target)
    if (refused) return loggedHandoffRefusal(callerId, target.id, refused)
    const problem = await this.own().toolRegistry.toolProblem(tool)
    if (problem) return loggedHandoffRefusal(callerId, target.id, { why: 'failed', error: problem })

    const now = this.host.meta.get(target.id)
    if (!now) return loggedHandoffRefusal(callerId, target.id, { why: 'gone', name: target.name })
    const again = this.assistantRefusal(callerId, now)
    if (again) return loggedHandoffRefusal(callerId, now.id, again)

    return this.holding(now.id, async () => {
      const note = await this.own().handoffs.handoffNotes.exportHandoffRecord(now.id, tool)
      return await this.succeed(callerId, now, tool, note, instructions)
    }).catch((e: unknown): HandoffResult => ({ ok: false, refused: { why: 'failed', error: errorMessage(e) } }))
  }

  async forHubsAssistant(sessionId: string, tool: ToolName): Promise<{ heir: SessionInfo; notePath?: string }> {
    const r = await this.handoff(null, this.host.sessionOf(sessionId), { tool })
    if (!r.ok) throw rpcError(this.host.sessionTexts.handoffRefused(r.refused))
    return { heir: this.host.sessionOf(r.sessionId), notePath: r.path }
  }

  async across(linked: Pick<LinkedSessions, 'handoff'>, callerId: string, target: SessionInfo, opts: { tool?: ToolName; instructions?: string }): Promise<HandoffResult> {
    const refused = this.assistantRefusal(callerId, target)
    if (refused) return loggedHandoffRefusal(callerId, target.id, refused)
    return this.holding(target.id, async () => {
      const tool = opts.tool ?? target.tool
      const made = await linked.handoff(target.id, tool)
      if (!made.ok) return loggedHandoffRefusal(callerId, target.id, { why: 'across', said: made.said })
      const sent = opts.instructions ? await this.modules().mail.view.linkedMail?.send(callerId, made.sessionId, opts.instructions) : null
      return { ok: true, sessionId: made.sessionId, sessionName: target.name, tool, from: target.id, path: made.notePath, ...(sent && !sent.ok ? { unsent: sent.said } : {}) }
    })
  }

  private async seatOf(target: SessionInfo) {
    const { id, projectId, startedFromHub, level } = target
    const hub = startedFromHub && (level ?? 1) > 1 ? startingHub(this.host.store.settings, id) : null
    return { projectId: projectId!, ...(await this.own().access.heirFolder(target)), ...(hub ? { startedByHub: hub } : {}) }
  }

  private async holding<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    this.running.add(sessionId)
    try {
      return await work()
    } finally {
      this.running.delete(sessionId)
    }
  }

  private async succeed(
    callerId: string | null,
    target: SessionInfo,
    tool: ToolName,
    note: { text: string; path: string },
    instructions: string | undefined,
  ): Promise<HandoffResult> {
    const callerName = this.host.meta.get(callerId ?? '')?.name ?? 'Assistant'
    const seat = await this.seatOf(target)
    const info = await this.own().starts.createSession({
      ...seat,
      ...heirSettings(target, tool, await this.remembered(seat.projectId, tool)),
      initialPrompt: handoffOpening(target.name, note.text, note.path, instructions ? { from: this.host.sessionTexts.assistantFrom(callerName), text: instructions } : undefined),
      handoff: { from: target.name, note: note.text, fromSessionId: target.id },
      handedOffBy: { sessionId: callerId, told: (successorId) => ({ by: callerName, tool, successorId }) },
    })
    this.own().sessionSettings.rename(info.id, target.name)
    console.error(`[agent-host] assistant ${callerId?.slice(0, 8) ?? 'of the hub'} handed off ${target.id.slice(0, 8)} -> ${info.id.slice(0, 8)} (${tool})`)
    return { ok: true, sessionId: info.id, sessionName: target.name, tool, from: target.id, path: note.path }
  }

  async forWindow(sessionId: string, opts: { tool: ToolName; deleteOld: boolean }, personsPick: boolean): Promise<SessionInfo> {
    const target = this.host.sessionOf(sessionId)
    const assistant = this.own().assistantSlot.assistantPeek()?.id === sessionId
    return this.replace(target, opts.tool, { assistant, keeps: true, deleteOld: assistant || opts.deleteOld, personsPick })
  }

  async resetAssistant(): Promise<SessionInfo> {
    const target = this.own().assistantSlot.assistantPeek()
    if (!target) throw rpcError('There is no Assistant to reset')
    return this.replace(target, target.tool, RESET)
  }

  private async replace(
    target: SessionInfo,
    tool: ToolName,
    how: ReplaceHow,
  ): Promise<SessionInfo> {
    const sessionId = target.id
    if (!how.assistant && !target.projectId) throw rpcError(HANDOFF_FROM_ELSEWHERE)
    const refused = this.refusal(target, how.assistant)
    if (refused) throw rpcError(this.host.sessionTexts.handoffRefused(refused))
    return this.holding(sessionId, async () => {
      const seat = how.assistant ? ({ projectId: null, kind: ASSISTANT_KIND, cwd: assistantHome() } as const) : await this.seatOf(target)
      const note = how.keeps ? await this.own().handoffs.handoffNotes.exportHandoffRecord(sessionId, tool) : null
      const info = await this.own().starts.createSession({
        ...seat,
        ...heirSettings(target, tool, seat.projectId ? await this.remembered(seat.projectId, tool) : { model: null, effort: null }),
        ...(note
          ? {
              initialPrompt: handoffOpening(target.name, note.text, note.path),
              handoff: { from: target.name, note: note.text, fromSessionId: sessionId, ...(how.deleteOld ? { removesOriginal: true } : {}) },
            }
          : {}),
        ...(how.personsPick ? { personsPick: true as const } : {}),
      })
      this.own().sessionSettings.rename(info.id, target.name)
      await this.retire(sessionId, info.id, how)
      return this.host.meta.get(info.id) ?? info
    })
  }

  private async retire(sessionId: string, heirId: string, how: ReplaceHow): Promise<void> {
    if (!how.keeps) this.children.moveChildren(sessionId, heirId, 'reset')
    this.own().layout.handedOff(sessionId, heirId)
    this.host.emit({ type: 'session_handed_off', sessionId, to: heirId })
    if (how.deleteOld) {
      if (this.host.meta.get(sessionId)?.starred) this.own().archive.star(sessionId, false)
      await this.own().archive.trash.trashSession(sessionId, undefined, true)
    }
    if (how.assistant) this.own().assistantSlot.roleFollows(heirId)
  }

  async finishAssistantReplace(): Promise<void> {
    const heir = this.own().assistantSlot.assistantPeek()
    if (!heir) return
    await this.holding(heir.id, async () => {
      for (const m of this.host.meta.values()) {
        if (m.id !== heir.id && isAssistantRow(m)) await this.retire(m.id, heir.id, RESET)
      }
    })
  }

  private remembered(projectId: string, tool: ToolName): Promise<ToolDefaults> {
    return usableDefaults(this.host.store.projects.projectToolDefaults(projectId)[tool], () => this.own().toolQueries.listModels(tool))
  }

}
