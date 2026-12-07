import type { SessionCore } from '../session-core.js'
import type { SessionInfo } from '@cc/protocol'
import type { HostCards } from '../cards/host-cards.js'
import { busyWith, errorMessage } from '@cc/protocol'
import type { HandOverScope } from '../../dev-services/store/mailbox.js'
import type { HandedOverMessage } from '../../mail/handoff.js'
import type { SessionAppWiring } from '../session-app-wiring.js'
import type { HandedOffBy, MovedCan, MovedChild, MovedState, SessionTexts } from '../session-texts.js'

/** What a handoff's move of the original's children reaches of the session manager (#428), read when used, never kept */
export type HandoffChildrenHost = Pick<SessionCore, 'emit' | 'meta' | 'onEvent' | 'store'> &
  {
    /** The children module's record of who owns a child's work (`ChildOwnership.moveOwner`) */
    readonly children: { moveOwner(from: string, to: string, sessions: readonly string[]): void }
    /** A session as Centralu's word names it to another: as `sessions` read lists it, or its id once it is gone */
    nameOf: (sessionId: string) => string
    readonly sessionTexts: SessionTexts
  } &
  {
    /** The original's children on linked machines, given to the heir (`RemoteAgents.moveCaller`): their ids */
    readonly remoteAgents: { moveCaller(from: string, to: string): string[] }
    readonly hostCards: HostCards
  } &
  {
    /** The mail that waited for the session may go (#1347). Never throws */
    mailPoke: (sessionId: string) => void
    /** Whether a turn runs in the session for anyone: its state, or a wait on it not settled yet (`TurnInputs.turnRunning`) */
    turnRunning: (m: SessionInfo) => boolean
    /** The apps a session attached itself (#1638) */
    readonly apps: Pick<SessionAppWiring, 'appAccess'>
    /** The original's mail and the tasks it gave the children that move, moved to the successor inside the store's transaction (`Handoffs.handOver`); nothing without a mailbox */
    mailHandOver: (fromSessionId: string, toSessionId: string, which: HandOverScope, children: readonly string[]) => HandedOverMessage[]
  }

/**
 * The original's children, moved to the session that took over by a handoff (#693, #738), and the section of the handoff note
 * that lists them. What it reaches of the manager is `HandoffChildrenHost`.
 */
export class HandoffChildren {
  constructor(private readonly host: HandoffChildrenHost) {}

  /**
   * A handoff moves the original's children to the session that took over (#693, #738, #1475): left with the original, their
   * replies would go to a session the person no longer works in, the new session could not stop or archive them (only
   * the starter can), and once the original was deleted they would have nobody. Every child moves, the settled ones too (often
   * still in use), with what else is owed: the mail they still owe a reply to, another project's answer not yet read, a start
   * request whose card still stands. `scope` is whether the original goes, and so what of its mail moves: `kept` (the original
   * stays: the mail those children sent it moves, the rest stays with it to read and answer), `goes` (the window removes it
   * next: all its unsettled mail moves too), `removed` (it is being removed now, see below). Everything stored moves in one
   * transaction (`Store.moveChildren`), then the host's memory with no await between, so a host that takes over after a swap
   * reads one owner either way. An original that stays is told what went where, in one line with `handedOffBy`'s words when
   * the Assistant handed it off (#694, #2360), and a call of its own still waiting on one of them ends with where it went.
   */
  moveChildren(from: string, to: string, scope: 'kept' | 'goes' | 'removed', handedOffBy?: HandedOffBy): MovedChild[] {
    // **No permission check here.** The caller must have established that the new session may take over the original: the person's handoff
    // (the window's RPC), or the Assistant's handoff_session (#694), which reaches this through `createSession` only after `HandoffFlow` has
    // checked its authority over the original. Any other agent-facing path must check its own authority the same way before it does.
    const original = this.host.meta.get(from)
    const heir = this.host.meta.get(to)
    if (!original || !heir || from === to || original.projectId !== heir.projectId) return []
    // Named by the successor's id: its name here is still the opening's, given before the rename
    const tellOriginal = (moved: readonly MovedChild[] = []) => {
      const text = this.host.sessionTexts.originalTold({ handedOffBy: handedOffBy ?? null, heir: { name: heir.name, id: to }, moved })
      if (text) this.host.onEvent({ type: 'notice', sessionId: from, level: 'info', from: 'Centralu', label: 'handoff', text })
    }
    // Its children on linked machines go to the heir too (#1038), and the tasks it gave them with its mail below (#1948 step 6)
    const remote = this.host.remoteAgents.moveCaller(from, to)
    const removed = scope === 'removed'
    const stateOf = (s: SessionInfo): MovedState => {
      // A card first, as the busy rule reads it (`busyWith`): a question blocks the session as an approval does
      const card = busyWith(s)
      if (card === 'question' || card === 'approval') return card
      if (this.host.turnRunning(s)) return 'working'
      // Settled: nothing is owed, and it is often still in use, so it moves with the rest (#738, #1475)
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
      // What the new session can actually do with it, by what moved (#693)
      const can: MovedCan = project !== undefined ? 'read' : s.askedBy === from ? 'stop' : 'none'
      const folded = state === 'finished' && project === undefined && s.askedBy === from
      moved.push({ handle: id, name: this.host.nameOf(id), state, can, ...(project !== undefined ? { project } : {}), ...(folded ? { folded: true } : {}) })
    }
    /*
     * The original's mail moves in the same transaction (#1574, docs/plans/mailbox.md §7.7). An original that goes gives every unsettled
     * watched row and unread message it holds; one that stays gives those from the children that moved, so a child's word reaches the
     * successor. The rest stays with an original that stays: it is still there to read and answer it, and work it was given is its own
     * until it goes, when all of it moves (scope `removed`)
     */
    const mailChildren = [...sessions, ...remote]
    const mailWhich = scope === 'kept' ? (mailChildren.length ? { senders: mailChildren } : null) : 'all'
    let threads: HandedOverMessage[] = []
    try {
      this.host.store.children.moveChildren(
        from,
        to,
        { sessions },
        // The mail's one move (docs/plans/mailbox.md §10.6.5): what the original holds, and the work it gave the children that move
        () => {
          if (mailWhich !== null) threads = this.host.mailHandOver(from, to, mailWhich, mailChildren)
        },
      )
    } catch (e) {
      console.error(`[agent-host] handoff left the children and the mail with ${from.slice(0, 8)}: ${errorMessage(e)}`)
      tellOriginal()
      return []
    }
    const childCount = moved.length
    moved.push(...threads.map(movedMessage))
    if (!moved.length) {
      tellOriginal()
      return []
    }
    /*
     * The unread mail that moved waits for the successor. One being created takes it at the end of its first turn, after the note;
     * a successor that is told now (an original removed later) is poked once the move has committed
     */
    if (removed && threads.some((t) => t.unread)) this.host.mailPoke(to)

    for (const id of sessions) {
      const s = this.host.meta.get(id)!
      if (s.askedBy !== from && s.parentSessionId !== from) continue
      if (s.askedBy === from) s.askedBy = to
      if (s.parentSessionId === from) s.parentSessionId = to
      this.host.emit({ type: 'session_owner', sessionId: id, askedBy: s.askedBy ?? null, parentSessionId: s.parentSessionId ?? null })
    }
    if (childCount) this.host.children.moveOwner(from, to, sessions)
    // `removed`: the original is being removed now (`trashSessionOnce`). Its children go to the session that inherited its handoff
    // (`askedBy`/`parentSessionId`, with the tasks, reports and delegations that are theirs), since an orphan is worse; that session
    // is told in its conversation (its note was read long ago), and the original, about to go, is told nothing.
    if (scope === 'removed') {
      this.host.onEvent({
        type: 'notice', sessionId: to, level: 'info', from: 'Centralu', label: 'handoff',
        text: this.host.sessionTexts.heirTold({ original: { name: original.name, id: from }, moved }),
      })
    } else tellOriginal(moved)
    console.error(`[agent-host] handoff ${from.slice(0, 8)} -> ${to.slice(0, 8)} (${scope}): moved ${sessions.length} session(s), ${threads.length} mail message(s)`)
    return moved
  }

  /**
   * The apps of a handoff's original (#1638), as the note lists them: those the successor can call now (copied before it started, `AppAccess.carry`,
   * and counted under its own trust), and those it must attach again, an attachment that does not apply to it.
   */
  carriedApps(to: string): MovedChild[] {
    const access = this.host.apps.appAccess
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

/**
 * A message the handoff moved (#1574, docs/plans/mailbox.md §7.7), as the note lists it: its first line, whether it waits for the successor's
 * answer, and what to do with it. The handle is the message's id, for the `mail` tool
 */
function movedMessage(m: HandedOverMessage): MovedChild {
  return { handle: m.messageId, name: m.firstLine, state: m.unread ? 'unread' : 'awaiting', can: 'answer', message: true }
}
