/**
 * A party that goes and one that takes over (docs/plans/mailbox.md §7.7, §10.6.5): a handoff's one move of the original's mail and of the mail it sent
 * the children that move, the Assistant's role moving, and on a machine a hub's handoff of what it sent there (`MessageService.handoffs`). Each runs in
 * the service's transaction (`run`), since what it writes is told to the listeners only once that commits
 */
import type { HandOverScope, MailFacts, MailKind, MailStore } from '../dev-services/store/mailbox.js'
import { parseAddress } from '../kernel/address.js'
import type { MailReach } from './reach.js'
import { hash16 } from './rules.js'
import { firstLineOf } from '../kernel/quoting.js'

export type HandedOverMessage = { messageId: string; firstLine: string; unread: boolean }

/** What it writes with: the service's records, reach, clock and transaction, and its writer of Centralu's messages */
type HandoffDeps = {
  records: MailStore
  reach: Pick<MailReach, 'projectOf'>
  now: () => number
  run: <T>(fn: () => T) => T
  centralu: (recipient: string, m: { kind: MailKind; body: string; facts: MailFacts; dedupeKey: string }) => unknown
  /** Whether an address is a session on another computer (`MessageService.across`) */
  across: (address: string) => boolean
}

export class Handoffs {
  /** Tasks across a link a handoff re-pointed, for `takeMoves` */
  private readonly queuedMoves: { from: string; to: string; ids: string[] }[] = []

  constructor(private readonly d: HandoffDeps) {}

  /**
   * The handoff (§7.7, §10.6.5), its one move: `from`'s unsettled watched rows and unread mail move to `to`, and the mail `from` sent the sessions that
   * move (`children`) and still waits for their reply becomes `to`'s; the successor is told of each message. Called inside the children's move
   */
  handOver(from: string, to: string, scope: HandOverScope, children: readonly string[] = scope === 'all' ? [] : scope.senders): HandedOverMessage[] {
    return this.d.run(() => {
      const plan = this.handOverPreview(from, to, scope)
      // The heir is told of what comes to it, not of a row it already had
      const fresh = plan.filter((p) => this.d.records.messages.recipient(p.messageId, to) === undefined)
      this.d.records.moves.moveRows(from, to, scope)
      /*
       * Mail `from` sent the children that move and still waits for their reply becomes `to`'s, its one id kept: the reply the child writes to it, its
       * result, goes to `to`, the session that is its parent now (`to: "parent"` names it too). Not mail that also went to a session that stays. Its
       * words are `from`'s, not `to`'s: fact `handedOver` says so, and keeps an heir that is the Assistant from passing them off as the person's
       * (`forPersonOf`). Across a link (#1948 step 6) the machine is told (`movedAcross`)
       */
      const across: string[] = []
      const taken = new Set<string>()
      for (const row of this.d.records.replies.watchedFrom(from)) {
        if (!children.includes(row.recipient) || taken.has(row.messageId)) continue
        const m = this.d.records.messages.message(row.messageId)
        if (!m || this.d.records.messages.recipients(m.id).some((r) => !children.includes(r.recipient))) continue
        taken.add(m.id)
        this.d.records.messages.repoint(m.id, to, this.d.reach.projectOf(to), { ...m.facts, handedOver: true })
        if (this.d.across(row.recipient)) across.push(m.id)
      }
      this.movedNotice(to, fresh.map((p) => p.messageId))
      // The start_agent task that started a child across a link names its parent there (`ReachHost.starterElsewhere`, #2520): it moves with the child once reported too
      for (const child of children.filter((c) => this.d.across(c))) {
        const first = this.d.records.messages.firstOf(child, 'start_agent')
        if (first?.sender !== from || across.includes(first.id)) continue
        this.d.records.messages.repoint(first.id, to, this.d.reach.projectOf(to), { ...first.facts, handedOver: true })
        across.push(first.id)
      }
      // What a session across a link wrote `from` and moved here: its host checks a reply against its own copy's rows, so they move there too (#2530)
      for (const p of plan) if (this.d.across(this.d.records.messages.message(p.messageId)?.sender ?? '')) across.push(p.messageId)
      if (across.length) this.queuedMoves.push({ from, to, ids: across })
      return plan
    })
  }

  /**
   * On a machine: a hub's handoff gave the tasks it sent here (`ids`) from its session `from` to its session `to` (`host.mailMove`, #1948 step 6). Only an
   * open task of this host's that `from` sent is moved, and its start_agent task, settled or not, which names a session's parent here (#2520); it keeps its rows, its delivery and the turn it runs in, and reads as handed over (fact
   * `handedOver`), so an heir's words never pass for the Assistant's. A message a session here sent `from` that the hub moved gives its row to `to`
   * (#2530), so the heir's reply answers one it may read. The caller checks that both are that hub's. Returns how many moved
   */
  moveAcross(from: string, to: string, ids: readonly string[]): number {
    return this.d.run(() => {
      let moved = 0
      for (const id of new Set(ids)) {
        const m = this.d.records.messages.message(id)
        if (m && m.sender !== from && parseAddress(m.sender)?.kind === 'session' && !this.d.across(m.sender)) {
          moved += this.d.records.moves.moveRows(from, to, 'all', [id]).length
          continue
        }
        if (!m || m.sender !== from || m.kind !== 'message') continue
        if (m.origin !== 'start_agent' && !this.d.records.messages.recipients(id).some((r) => r.settled === null)) continue
        this.d.records.messages.repoint(id, to, null, { ...m.facts, handedOver: true })
        moved++
      }
      return moved
    })
  }

  /** The handoffs that moved tasks across a link, for the links to tell the machines (`MailAcross.movedAcross`); taken once */
  takeMoves(): { from: string; to: string; ids: string[] }[] {
    return this.queuedMoves.splice(0)
  }

  /** What `handOver` would move, read only: each message by id and the first line of its words, for the handoff note to quote */
  handOverPreview(from: string, to: string, scope: HandOverScope = 'all'): HandedOverMessage[] {
    return this.d.records.moves.movable(from, to, scope).flatMap((id) => {
      const m = this.d.records.messages.message(id)
      return m ? [{ messageId: id, firstLine: firstLineOf(m.body, 160), unread: this.d.records.messages.recipient(id, from)?.readAt === null }] : []
    })
  }

  /** The Assistant's role is `to`'s (D15): rows sent to the role that another session held are delivered afresh, read or not, and the new Assistant is told of each. Returns how many */
  roleMoved(to: string): number {
    return this.d.run(() => {
      const ids = this.d.records.moves.moveRole(to)
      this.movedNotice(to, ids)
      return ids.length
    })
  }

  /** Rows came to `to` from another holder (a handoff, the role's move): one quiet notice for the move, so it knows why the messages are there (key `handover:`) */
  private movedNotice(to: string, messageIds: readonly string[]): void {
    if (messageIds.length === 0 || parseAddress(to)?.kind !== 'session') return
    const moved = messageIds.length === 1 ? 'A message addressed to the previous holder was moved to you.' : `${messageIds.length} messages addressed to the previous holder were moved to you.`
    this.d.centralu(to, {
      kind: 'notice',
      body: moved,
      facts: { quiet: true, handedOver: true },
      dedupeKey: `handover:${to}:${hash16(messageIds)}`,
    })
  }
}
