import type { HandOverScope, MailFacts, MailKind, MailRow, MailStore } from '../dev-services/store/mailbox.js'
import { PERSON, parseAddress } from '../kernel/address.js'
import { shownWords } from './port.js'
import type { MailReach } from './reach.js'
import { hash16 } from './rules.js'
import { firstLineOf } from '../kernel/quoting.js'

export type HandedOverMessage = { messageId: string; firstLine: string; unread: boolean }

type HandoffDeps = {
  records: MailStore
  reach: Pick<MailReach, 'projectOf'>
  now: () => number
  run: <T>(fn: () => T) => T
  centralu: (recipient: string, m: { kind: MailKind; body: string; facts: MailFacts; dedupeKey: string }) => unknown
  changed: (m: MailRow, recipients: readonly string[]) => void
  across: (address: string) => boolean
}

export class Handoffs {
  private readonly queuedMoves: { from: string; to: string; ids: string[] }[] = []

  constructor(private readonly d: HandoffDeps) {}

  handOver(from: string, to: string, scope: HandOverScope, children: readonly string[] = scope === 'all' ? [] : scope.senders): HandedOverMessage[] {
    return this.d.run(() => {
      const plan = this.handOverPreview(from, to, scope)
      const fresh = plan.filter((p) => this.d.records.messages.recipient(p.messageId, to) === undefined)
      this.d.records.moves.moveRows(from, to, scope)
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
      this.movedFromPerson(to, plan.map((p) => p.messageId))
      for (const child of children.filter((c) => this.d.across(c))) {
        const first = this.d.records.messages.firstOf(child, 'start_agent')
        if (first?.sender !== from || across.includes(first.id)) continue
        this.d.records.messages.repoint(first.id, to, this.d.reach.projectOf(to), { ...first.facts, handedOver: true })
        across.push(first.id)
      }
      for (const p of plan) if (this.d.across(this.d.records.messages.message(p.messageId)?.sender ?? '')) across.push(p.messageId)
      if (across.length) this.queuedMoves.push({ from, to, ids: across })
      return plan
    })
  }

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

  takeMoves(): { from: string; to: string; ids: string[] }[] {
    return this.queuedMoves.splice(0)
  }

  handOverPreview(from: string, to: string, scope: HandOverScope = 'all'): HandedOverMessage[] {
    return this.d.records.moves.movable(from, to, scope).flatMap((id) => {
      const m = this.d.records.messages.message(id)
      return m ? [{ messageId: id, firstLine: firstLineOf(shownWords(m), 160), unread: this.d.records.messages.recipient(id, from)?.readAt === null }] : []
    })
  }

  roleMoved(to: string): number {
    return this.d.run(() => {
      const ids = this.d.records.moves.moveRole(to)
      this.movedNotice(to, ids)
      return ids.length
    })
  }

  private movedFromPerson(to: string, messageIds: readonly string[]): void {
    for (const id of messageIds) {
      const m = this.d.records.messages.message(id)
      if (m?.sender === PERSON) this.d.changed(m, [to])
    }
  }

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
