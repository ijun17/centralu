import type { SessionChildren, SessionRemote } from '../sub-modules.js'
import type { SessionAppWiring, SessionEvents, TurnInputs } from '../port.js'
import type { SessionCore } from '../session-core.js'
import type { SessionInfo } from '@cc/protocol'
import { busyWith, errorMessage } from '@cc/protocol'
import type { HandedOverMessage, MovedSchedule } from '../../mail/port.js'
import { firstLineOf } from '../../kernel/quoting.js'
import type { HandedOffBy, MovedCan, MovedChild, MovedState, SessionTexts } from '../session-texts.js'
import { labelOf } from '../transcript-view.js'
import type { SessionsModules } from '../other-modules.js'

export type HandoffChildrenHost = Pick<SessionCore, 'emit' | 'meta' | 'store' | 'writeSession'> & { readonly sessionTexts: SessionTexts }

export type HandoffChildrenOwn = {
  readonly apps: Pick<SessionAppWiring, 'appAccess'>
  readonly children: Pick<SessionChildren, 'children'>
  readonly events: Pick<SessionEvents, 'onEvent'>
  readonly inputs: Pick<TurnInputs, 'turnRunning'>
  readonly remote: Pick<SessionRemote, 'remoteAgents'>
}

export class HandoffChildren {
  constructor(
    private readonly host: HandoffChildrenHost,
    private readonly own: () => HandoffChildrenOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail'>,
  ) {}

  moveChildren(from: string, to: string, scope: 'kept' | 'goes' | 'removed' | 'reset', handedOffBy?: HandedOffBy): MovedChild[] {
    const original = this.host.meta.get(from)
    const heir = this.host.meta.get(to)
    if (!original || !heir || from === to || original.projectId !== heir.projectId) return []
    const tellOriginal = (moved: readonly MovedChild[] = []) => {
      const text = this.host.sessionTexts.originalTold({ handedOffBy: handedOffBy ?? null, heir: { name: heir.name, id: to }, moved })
      if (text) this.own().events.onEvent({ type: 'notice', sessionId: from, level: 'info', from: 'Centralu', label: 'handoff', text })
    }
    const { remoteAgents } = this.own().remote
    const linked = remoteAgents.childrenOf(from)
    const remote = remoteAgents.moveCaller(from, to)
    const removed = scope === 'removed' || scope === 'reset'
    const stateOf = (s: SessionInfo): MovedState => {
      const card = busyWith(s)
      if (card === 'question' || card === 'approval') return card
      if (this.own().inputs.turnRunning(s)) return 'working'
      return 'finished'
    }
    const childIds = [...this.host.meta.values()].filter((s) => s.id !== from && s.id !== to && (s.askedBy === from || s.parentSessionId === from)).map((s) => s.id)
    const moved: MovedChild[] = []
    const sessions: string[] = []
    const projects = new Map(this.host.store.projects.listProjects().map((p) => [p.id, p.name]))
    for (const id of childIds) {
      const s = this.host.meta.get(id)
      if (!s) continue
      const state = stateOf(s)
      sessions.push(id)
      const project = s.projectId !== original.projectId ? (projects.get(s.projectId ?? '') ?? s.projectId ?? '') : undefined
      const can: MovedCan = project !== undefined && original.projectId ? 'read' : s.askedBy === from ? 'stop' : 'none'
      const folded = state === 'finished' && can === 'stop'
      moved.push({ handle: id, name: this.nameOf(id), state, can, ...(project !== undefined ? { project } : {}), ...(folded ? { folded: true } : {}) })
    }
    for (const s of linked) {
      const state = stateOf(s)
      moved.push({ handle: s.id, name: s.name, state, can: 'stop', ...(state === 'finished' ? { folded: true } : {}) })
    }
    const mailChildren = [...sessions, ...remote]
    const mailWhich = scope === 'kept' ? (mailChildren.length ? { senders: mailChildren } : null) : 'all'
    let threads: HandedOverMessage[] = []
    let schedules: MovedSchedule[] = []
    try {
      this.host.store.children.moveChildren(
        from,
        to,
        { sessions },
        () => {
          if (mailWhich !== null) threads = this.modules().mail.view.hooks.peek()?.handOver?.(from, to, mailWhich, mailChildren) ?? []
          schedules = this.modules().mail.view.hooks.peek()?.schedulesMove?.(from, to) ?? []
        },
      )
    } catch (e) {
      console.error(`[agent-host] handoff left the children and the mail with ${from.slice(0, 8)}: ${errorMessage(e)}`)
      tellOriginal()
      return []
    }
    moved.push(...threads.map(movedMessage), ...schedules.map(({ id, text }): MovedChild => ({ handle: id, name: firstLineOf(text, 120), state: 'scheduled', can: 'schedule', schedule: true })))
    if (!moved.length) {
      tellOriginal()
      return []
    }
    if (removed && threads.some((t) => t.unread)) this.modules().mail.view.mailPoke(to)

    for (const id of sessions) {
      const s = this.host.meta.get(id)!
      if (s.askedBy !== from && s.parentSessionId !== from) continue
      this.host.writeSession(s, { ...(s.askedBy === from ? { askedBy: to } : {}), ...(s.parentSessionId === from ? { parentSessionId: to } : {}) })
      this.host.emit({ type: 'session_owner', sessionId: id, askedBy: s.askedBy ?? null, parentSessionId: s.parentSessionId ?? null })
    }
    if (sessions.length) this.own().children.children.moveOwner(from, to, sessions)
    if (removed) {
      const fact = { original: { name: original.name, id: from }, moved }
      this.own().events.onEvent({
        type: 'notice', sessionId: to, level: 'info', from: 'Centralu', label: 'handoff',
        text: scope === 'reset' ? this.host.sessionTexts.resetTold(fact) : this.host.sessionTexts.heirTold(fact),
      })
    } else tellOriginal(moved)
    console.error(`[agent-host] handoff ${from.slice(0, 8)} -> ${to.slice(0, 8)} (${scope}): moved ${sessions.length} session(s), ${threads.length} mail message(s)`)
    return moved
  }

  private nameOf(id: string): string {
    const m = this.host.meta.get(id)
    return m ? labelOf(this.host.store.messages, m) : id
  }

  carriedApps(to: string): MovedChild[] {
    const access = this.own().apps.appAccess
    return [
      ...(access?.held(to) ?? []).map((a): MovedChild => ({
        handle: a.server, name: a.ref, app: true, state: 'attached',
        can: 'callApp',
      })),
      ...(access?.notHeld(to) ?? []).map((ref): MovedChild => ({
        handle: ref, name: ref, app: true, state: 'notAttached',
        can: 'reachApp',
      })),
    ]
  }
}

function movedMessage(m: HandedOverMessage): MovedChild {
  return { handle: m.messageId, name: m.firstLine, state: m.unread ? 'unread' : 'awaiting', can: 'answer', message: true }
}
