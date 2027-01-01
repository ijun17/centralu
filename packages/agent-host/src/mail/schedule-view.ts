import type { Schedule, ScheduleParty, SessionInfo } from '@cc/protocol'
import { isPerson, ownSessionId, parseAddress, sessionAddress } from '../kernel/address.js'
import { callsApp, dueAt, startsNew, type Kept } from './schedule-list.js'
import type { MiniappRef } from '../miniapps/port.js'
import { momentText, repeatWords } from './schedule-times.js'

export type ScheduleViewHost = {
  hostId: string
  session(id: string): SessionInfo | undefined
  parentOf(address: string): string | null
  assistantId(): string | null
  labelOf(address: string): string
  projectName(projectId: string): string | undefined
  appName(app: MiniappRef): string | undefined
}

export class ScheduleView {
  constructor(private readonly d: ScheduleViewHost) {}

  address(sessionId: string): string {
    return sessionAddress(this.d.hostId, sessionId)
  }

  aimedAt(s: Kept): string | null {
    if (typeof s.to === 'object') return 'sessionId' in s.to ? s.to.sessionId : null
    if (s.to === 'assistant') return this.d.assistantId()
    const address = s.to === 'self' ? s.by : s.to === 'parent' ? this.d.parentOf(s.by) : null
    return address === null ? null : ownSessionId(address, this.d.hostId)
  }

  wordsOf(s: Kept): string {
    return s.at !== undefined ? momentText(s.at) : repeatWords(s.every ?? '')
  }

  private party(sessionId: string | null, fallback: string | null = null): ScheduleParty {
    const s = sessionId === null ? undefined : this.d.session(sessionId)
    return { kind: 'session', sessionId, projectId: s?.projectId ?? null, name: fallback ?? (sessionId === null ? null : this.d.labelOf(this.address(sessionId))) }
  }

  private toShown(s: Kept): ScheduleParty {
    if (startsNew(s.to)) {
      const project = s.to.project ?? this.d.session(ownSessionId(s.by, this.d.hostId) ?? '')?.projectId ?? null
      return { kind: 'new', sessionId: null, projectId: project, name: project === null ? null : (this.d.projectName(project) ?? null) }
    }
    if (callsApp(s.to)) return { kind: 'miniapp', sessionId: null, projectId: s.to.miniapp.projectId, name: this.d.appName(s.to.miniapp) ?? s.to.miniapp.appId, appId: s.to.miniapp.appId, tool: s.to.tool }
    if (s.to === 'person') return { kind: 'person', sessionId: null, projectId: null, name: null }
    return this.party(this.aimedAt(s), typeof s.to === 'object' && 'shownId' in s.to ? s.to.shownId : null)
  }

  shown(s: Kept): Schedule {
    const party = parseAddress(s.by)
    return {
      id: s.id,
      text: s.text,
      to: this.toShown(s),
      by: isPerson(s.by) || party?.kind !== 'session' ? { kind: 'person', sessionId: null, projectId: null, name: null } : this.party(party.sessionId),
      ...(s.at !== undefined ? { at: momentText(s.at) } : {}),
      ...(s.every !== undefined ? { every: s.every } : {}),
      words: s.at !== undefined ? 'Once' : this.wordsOf(s),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      next: dueAt(s),
      paused: s.paused === true,
      runs: s.runs,
      can: ['run', s.paused ? 'resume' : 'pause', 'edit', 'delete'],
      machine: null,
    }
  }
}
