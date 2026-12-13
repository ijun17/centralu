import { ASSISTANT_KIND, busyWith, errorMessage, HANDOFF_FROM_ELSEWHERE, handoffOpening, heirSettings, presetWithin, SESSION_HANDOFF, usableDefaults, type ModelOption, type NormalizedEvent, type PresetAction, type SessionInfo, type ToolDefaults, type ToolName } from '@cc/protocol'
import type { ChangeAsker } from '../change-card.js'
import type { HandedOffBy, SessionTexts } from '../session-texts.js'
import { isAssistantRow, isOrdinary } from '../session-facts.js'
import { rpcError } from '../../kernel/rpc-error.js'
import type { SessionCore } from '../session-core.js'
import type { SessionsModules } from '../other-modules.js'
import type { HandoffChildren } from './handoff-children.js'
import { assistantHome } from '../../data-dir.js'
import { loggedHandoffRefusal, type HandoffRefused, type HandoffResult } from './handoff-refusal.js'

export type HandoffFlowHost = {
  readonly sessionTexts: Pick<SessionTexts, 'assistantFrom' | 'handoffCard' | 'handoffRefused'>
  readonly meta: SessionCore['meta']
  askHost: ChangeAsker['askHost']
  toolProblem(tool: string): Promise<string | null>
  heirTool(target: SessionInfo): ToolName
  presetAsks(sessionId: string, action: PresetAction, risky: boolean, log?: string): boolean
  sessionOf(sessionId: string): SessionInfo
  readonly store: { readonly projects: { projectToolDefaults(projectId: string): Record<string, ToolDefaults> } }
  listModels(tool: ToolName): Promise<{ supported: boolean; models: ModelOption[] }>
  readonly emit: (e: NormalizedEvent) => void
  readonly layout: { handedOff(from: string, to: string): void }
  setStarred(sessionId: string, starred: boolean): void
  readonly trash: { trashSession(sessionId: string, removeWorktree?: boolean, removeExternal?: boolean): Promise<void> }
  createSession(params: {
    projectId: string | null
    kind?: typeof ASSISTANT_KIND
    cwd: string
    tool: ToolName
    model?: string
    effort?: string
    verbosity?: string
    serviceTier?: string
    permissionPreset: SessionInfo['permissionPreset']
    initialPrompt?: string
    initialFrom?: { sessionId: string; name: string }
    handoff?: { from: string; note: string; fromSessionId: string; removesOriginal?: boolean }
    handedOffBy?: (successorId: string) => HandedOffBy
    personsPick?: true
  }): Promise<SessionInfo>
  rename(sessionId: string, name: string): void
  exportHandoffRecord(sessionId: string, toTool?: string): Promise<{ text: string; path: string }>
  readonly assistantSlot: { assistantPeek(): SessionInfo | null; roleFollows(assistantId: string): void }
}

type ReplaceHow = { assistant: boolean; keeps: boolean; deleteOld: boolean; personsPick: boolean }

const RESET: ReplaceHow = { assistant: true, keeps: false, deleteOld: true, personsPick: false }

export class HandoffFlow {
  private readonly running = new Set<string>()
  private readonly always = new Set<string>()

  constructor(
    private readonly host: HandoffFlowHost,
    private readonly modules: () => Pick<SessionsModules, 'projects'>,
    private readonly children: Pick<HandoffChildren, 'moveChildren'>,
  ) {}

  private refusal(target: SessionInfo, assistant = false): HandoffRefused | null {
    const name = target.name
    if (this.running.has(target.id)) return { why: 'running', name }
    if (!assistant && !isOrdinary(target)) return { why: 'notOrdinary', name }
    if (target.worktree) return { why: 'worktree', name }
    return null
  }

  private assistantRefusal(callerId: string, target: SessionInfo): HandoffRefused | null {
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

  private covered(callerId: string, target: SessionInfo): boolean {
    const caller = this.host.meta.get(callerId)
    return caller !== undefined && presetWithin(target.permissionPreset, caller.permissionPreset)
  }

  private asks(callerId: string, target: SessionInfo, log?: string): boolean {
    return this.host.presetAsks(callerId, 'handoff', !this.covered(callerId, target), log)
  }

  async handoff(
    callerId: string,
    target: SessionInfo,
    opts: { tool?: ToolName; instructions?: string },
    signal?: AbortSignal,
  ): Promise<HandoffResult> {
    const tool = opts.tool ?? this.host.heirTool(target)
    const instructions = opts.instructions?.trim() || undefined
    const refused = this.assistantRefusal(callerId, target)
    if (refused) return loggedHandoffRefusal(callerId, target.id, refused)
    const problem = await this.host.toolProblem(tool)
    if (problem) return loggedHandoffRefusal(callerId, target.id, { why: 'failed', error: problem })

    let always = false
    const uncarded = !this.asks(callerId, this.host.meta.get(target.id) ?? target)
    if (!uncarded && !this.always.has(callerId)) {
      const decision = await this.host.askHost(callerId, { kind: 'other', about: SESSION_HANDOFF, raw: this.host.sessionTexts.handoffCard({ name: target.name, tool, preset: target.permissionPreset, instructions }) }, signal)
      if (decision === 'deny') return loggedHandoffRefusal(callerId, target.id, { why: 'denied', name: target.name })
      if (decision === null) return loggedHandoffRefusal(callerId, target.id, { why: 'withdrawn' })
      always = decision === 'always'
    }
    const now = this.host.meta.get(target.id)
    if (!now) return loggedHandoffRefusal(callerId, target.id, { why: 'gone', name: target.name })
    const again = this.assistantRefusal(callerId, now)
    if (again) return loggedHandoffRefusal(callerId, now.id, again)
    if (always) this.always.add(callerId)

    return this.holding(now.id, async () => {
      if (uncarded && this.asks(callerId, now, `${SESSION_HANDOFF} of ${now.id} (to ${tool})`)) {
        return loggedHandoffRefusal(callerId, now.id, { why: 'presetChanged', name: now.name })
      }
      const note = await this.host.exportHandoffRecord(now.id, tool)
      return await this.succeed(callerId, now, tool, note, instructions, uncarded)
    }).catch((e: unknown): HandoffResult => ({ ok: false, refused: { why: 'failed', error: errorMessage(e) } }))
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
    callerId: string,
    target: SessionInfo,
    tool: ToolName,
    note: { text: string; path: string },
    instructions: string | undefined,
    uncarded: boolean,
  ): Promise<HandoffResult> {
    if (uncarded && this.asks(callerId, target)) {
      return { ok: false, refused: { why: 'presetChanged', name: target.name } }
    }
    const callerName = this.host.meta.get(callerId)?.name ?? 'Assistant'
    const projectId = target.projectId!
    const info = await this.host.createSession({
      projectId,
      cwd: this.modules().projects.registry.cwdOf(projectId),
      ...heirSettings(target, tool, await this.remembered(projectId, tool)),
      initialPrompt: handoffOpening(target.name, note.text, note.path, instructions ? { from: this.host.sessionTexts.assistantFrom(callerName), text: instructions } : undefined),
      initialFrom: { sessionId: callerId, name: callerName },
      handoff: { from: target.name, note: note.text, fromSessionId: target.id },
      handedOffBy: (successorId) => ({ by: callerName, tool, successorId }),
    })
    this.host.rename(info.id, target.name)
    console.error(`[agent-host] assistant ${callerId.slice(0, 8)} handed off ${target.id.slice(0, 8)} -> ${info.id.slice(0, 8)} (${tool})`)
    return { ok: true, sessionId: info.id, sessionName: target.name, tool, from: target.id, path: note.path }
  }

  async forWindow(sessionId: string, opts: { tool: ToolName; deleteOld: boolean }, personsPick: boolean): Promise<SessionInfo> {
    const target = this.host.sessionOf(sessionId)
    const assistant = this.host.assistantSlot.assistantPeek()?.id === sessionId
    return this.replace(target, opts.tool, { assistant, keeps: true, deleteOld: assistant || opts.deleteOld, personsPick })
  }

  async resetAssistant(): Promise<SessionInfo> {
    const target = this.host.assistantSlot.assistantPeek()
    if (!target) throw rpcError('There is no Assistant to reset')
    return this.replace(target, target.tool, RESET)
  }

  private async replace(
    target: SessionInfo,
    tool: ToolName,
    how: ReplaceHow,
  ): Promise<SessionInfo> {
    const sessionId = target.id
    const { projectId } = target
    const seat = how.assistant
      ? ({ projectId: null, kind: ASSISTANT_KIND, cwd: assistantHome() } as const)
      : projectId && { projectId, cwd: this.modules().projects.registry.cwdOf(projectId) }
    if (!seat) throw rpcError(HANDOFF_FROM_ELSEWHERE)
    const refused = this.refusal(target, how.assistant)
    if (refused) throw rpcError(this.host.sessionTexts.handoffRefused(refused))
    return this.holding(sessionId, async () => {
      const note = how.keeps ? await this.host.exportHandoffRecord(sessionId, tool) : null
      const info = await this.host.createSession({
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
      this.host.rename(info.id, target.name)
      await this.retire(sessionId, info.id, how)
      return this.host.meta.get(info.id) ?? info
    })
  }

  private async retire(sessionId: string, heirId: string, how: ReplaceHow): Promise<void> {
    if (!how.keeps) this.children.moveChildren(sessionId, heirId, 'reset')
    this.host.layout.handedOff(sessionId, heirId)
    this.host.emit({ type: 'session_handed_off', sessionId, to: heirId })
    if (how.deleteOld) {
      if (this.host.meta.get(sessionId)?.starred) this.host.setStarred(sessionId, false)
      await this.host.trash.trashSession(sessionId, false, true)
    }
    if (how.assistant) this.host.assistantSlot.roleFollows(heirId)
  }

  async finishAssistantReplace(): Promise<void> {
    const heir = this.host.assistantSlot.assistantPeek()
    if (!heir) return
    await this.holding(heir.id, async () => {
      for (const m of this.host.meta.values()) {
        if (m.id !== heir.id && isAssistantRow(m)) await this.retire(m.id, heir.id, RESET)
      }
    })
  }

  private remembered(projectId: string, tool: ToolName): Promise<ToolDefaults> {
    return usableDefaults(this.host.store.projects.projectToolDefaults(projectId)[tool], () => this.host.listModels(tool))
  }

}
