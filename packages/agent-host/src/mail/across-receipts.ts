import { errorMessage, oneLineText, type HostMailParams, type HubMailParams, type MailMoveParams, type MailRowState } from '@cc/protocol'
import type { MailRow, RecipientRow } from '../dev-services/store/mailbox.js'
import { CENTRALU, PERSON_ID, isPerson, parseAddress, sessionAddress } from '../kernel/address.js'
import { AcrossCore, type AcrossPeers, type Route } from './across-core.js'
import { onSameComputer, onlyOne, sideOf } from './across-ids.js'
import { dropUntold, keepUntold, nextUntold, untoldList, type Untold } from './untold.js'

const TOLD_SLACK_MS = 10 * 60_000

const MOVE_IDS_PER_CALL = 500

const ROWS_PER_CALL = 200

export class AcrossReceipts extends AcrossCore {
  private readonly told = new Map<string, string>()
  private scheduled = false
  private syncing = false
  private again = false
  private untold = false
  private readonly passing = new Set<string>()
  private readonly passAgain = new Set<string>()
  private readonly telling = new Set<string>()
  private readonly waiting = untoldList(this.d.settings)

  linkUp(peers: AcrossPeers): void {
    this.peers = peers
    peers.onConnect?.(() => this.changed())
    this.changed()
  }

  movedAcross(moves: readonly { from: string; to: string; ids: readonly string[] }[]): void {
    for (const move of moves) {
      const byMachine = new Map<string, Set<string>>()
      for (const id of move.ids) {
        const parties = [...this.d.records.messages.recipients(id).map((row) => row.recipient), this.d.records.messages.message(id)?.sender ?? '']
        for (const party of parties) {
          const r = this.route(party)
          if (r?.kind === 'machine') byMachine.set(r.machineId, (byMachine.get(r.machineId) ?? new Set()).add(id))
        }
      }
      for (const [machineId, ids] of byMachine) {
        for (let i = 0; i < ids.size; i += MOVE_IDS_PER_CALL) this.keepMove(machineId, { from: move.from, to: move.to, ids: [...ids].slice(i, i + MOVE_IDS_PER_CALL) })
      }
    }
    this.soon(async () => void this.tellWaiting())
  }

  private keepMove(computer: string, move: MailMoveParams): void {
    this.waiting.write([...this.waiting.read(), { computer, move }])
  }

  moveFromHub(hub: { id: string; name: string }, p: MailMoveParams): { ok: true; moved: number } | { ok: false; why: string; text: string } {
    const [from, to] = [this.fromHubNames(hub.id, p.from), this.fromHubNames(hub.id, p.to)]
    const ours = (a: string) => {
      const party = parseAddress(a)
      return party?.kind === 'session' && party.host === hub.id && a !== sessionAddress(hub.id, PERSON_ID)
    }
    if (!ours(from) || !ours(to)) {
      this.d.log?.(`[mail] ${hub.name} asked to move tasks from ${oneLineText(p.from, 200)} to ${oneLineText(p.to, 200)}, which are not both its sessions: refused`)
      return { ok: false, why: 'not_allowed', text: `${hub.name} may move only work its own sessions gave here.` }
    }
    const moved = this.d.mailbox.handoffs.moveAcross(from, to, p.ids)
    if (moved < p.ids.length) this.d.log?.(`[mail] ${hub.name} moved ${moved} of ${p.ids.length} message(s) from ${from}: the rest are no open task it gave here, nor unread or open mail a session here sent it`)
    return { ok: true, moved }
  }

  changed(): void {
    if (!this.peers) return
    if (this.syncing) {
      this.again = true
      return
    }
    if (this.scheduled) return
    this.scheduled = true
    this.soon(() => {
      this.scheduled = false
      return this.sync()
    })
  }

  private soon(tell: () => Promise<void>): void {
    ;(this.d.soon ?? ((fn) => setImmediate(fn)))(() => void tell().catch((e: unknown) => this.failed(`what other computers must be told could not be read: ${errorMessage(e)}`)))
  }

  retryUntold(): void {
    if (this.untold && !this.syncing) return this.changed()
    if (this.peers) this.retryOwed()
    this.tellWaiting()
  }

  private failed(what: string): void {
    this.untold = true
    this.d.log?.(`[mail] ${what}`)
  }

  async sync(): Promise<void> {
    if (this.syncing || !this.peers) return
    this.syncing = true
    try {
      do {
        this.again = false
        await this.syncOnce()
      } while (this.again)
    } finally {
      this.syncing = false
    }
  }

  protected async syncOnce(): Promise<void> {
    this.untold = false
    this.retryOwed()
    const out = new Map<string, { peer: { kind: 'hub'; id: string } | { kind: 'machine'; id: string }; rows: (MailRowState & { sender: string })[]; keys: [string, string][] }>()
    const at = this.now()
    let all = true
    const moving = new Set(this.tellWaiting().flatMap((w) => ('move' in w ? w.move.ids.map((id) => `${w.computer}|${id}`) : [])))
    const mark = this.d.toldAt?.get() ?? null
    for (const row of this.d.records.moves.acrossRows(this.d.hostId, this.peers?.machineIds?.() ?? [], mark === null ? 0 : Math.max(0, mark - TOLD_SLACK_MS))) {
      const copy = this.foreign(row.recipient)
      if (copy && row.settled !== 'withdrawn') continue
      const toward = this.route(copy ? row.recipient : row.sender)
      if (!toward || toward.kind === 'here') continue
      const state = stateOf(row)
      const key = `${row.messageId}|${row.recipient}`
      const sig = JSON.stringify(state)
      if (this.told.get(key) === sig) continue
      const moveWaits = toward.kind === 'machine' && moving.has(`${toward.machineId}|${row.messageId}`)
      all &&= !moveWaits
      if (moveWaits) continue
      const peer = toward.kind === 'hub' ? { kind: 'hub' as const, id: toward.hubId } : { kind: 'machine' as const, id: toward.machineId }
      const k = `${peer.kind}:${peer.id}`
      const batch = out.get(k) ?? { peer, rows: [], keys: [] }
      const named = peer.kind === 'hub' ? { ...state, recipient: this.asHubNames(peer.id, state.recipient), sender: this.asHubNames(peer.id, row.sender) } : { ...state, sender: row.sender }
      batch.rows.push(named)
      batch.keys.push([key, sig])
      out.set(k, batch)
    }
    await Promise.all(
      [...out.values()].map(async (b) => {
        const p = b.peer.kind === 'hub' ? this.peers?.hub?.(b.peer.id) : this.peers?.machine?.(b.peer.id)
        if (!p) return
        if (!p.reachable) return void (all = false)
        try {
          for (let i = 0; i < b.rows.length; i += ROWS_PER_CALL) await p.call(b.peer.kind === 'hub' ? 'hub.mailRows' : 'host.mailRows', { rows: b.rows.slice(i, i + ROWS_PER_CALL) })
          for (const [key, sig] of b.keys) this.told.set(key, sig)
        } catch (e) {
          all = false
          this.failed(`${p.name} could not be told what became of ${b.rows.length} message(s): ${errorMessage(e)}`)
        }
      }),
    )
    if (all && !this.again) this.d.toldAt?.set(at)
  }

  async rows(rows: readonly (MailRowState & { sender?: string })[], from: { hub: string } | { machine: string }): Promise<void> {
    const onward = new Map<string, MailRowState[]>()
    for (const raw of rows) {
      const recipient = 'hub' in from ? this.fromHubNames(from.hub, raw.recipient) : raw.recipient
      const sender = raw.sender === undefined ? undefined : 'hub' in from ? this.fromHubNames(from.hub, raw.sender) : raw.sender
      const row = { ...pickState(raw), recipient }
      if (this.tells(from, recipient)) this.adopt(row.messageId, recipient)
      const here = this.d.records.messages.recipient(row.messageId, recipient) ?? this.rowMovedThere(row.messageId, recipient, row.settled === 'withdrawn')
      if (here) {
        const side = this.foreign(recipient) ? 'copy' : 'recipient'
        const message = this.d.records.messages.message(row.messageId)
        const stored = message?.sender
        if (!this.tells(from, side === 'copy' ? recipient : stored)) continue
        if (sender !== undefined && sender !== stored) {
          if (!sender || !('machine' in from) || side !== 'copy' || message?.facts.handedOver !== true || stored === undefined) continue
          if (!this.waiting.read().some((w) => w.computer === from.machine && 'move' in w && w.move.to === stored && w.move.ids.includes(row.messageId))) this.keepMove(from.machine, { from: sender, to: stored, ids: [row.messageId] })
          this.changed()
        }
        const renamed = side === 'copy' && here.recipient !== recipient
        if (renamed) this.rename(here, recipient)
        if (this.d.records.moves.mergeAcross(renamed ? row : { ...row, recipient: here.recipient }, side) || renamed) {
          if ([recipient, stored ?? ''].some(isPerson)) this.d.mailbox.announce(message?.rootId)
          const merged = this.d.records.messages.recipient(row.messageId, recipient)
          const sig = merged && JSON.stringify(stateOf(merged))
          if (sig && sig === JSON.stringify(stateOf(row))) this.told.set(`${row.messageId}|${recipient}`, sig)
        }
        continue
      }
      if (!('machine' in from)) continue
      const withdrawn = row.settled === 'withdrawn'
      const target = this.route(withdrawn ? recipient : (sender ?? ''))
      if (target?.kind !== 'machine' || target.machineId === from.machine || !this.tells(from, withdrawn ? sender : recipient)) continue
      onward.set(target.machineId, [...(onward.get(target.machineId) ?? []), { ...row, ...(sender ? { sender } : {}) }])
    }
    for (const [id, list] of onward) {
      const dropped = keepUntold(this.waiting, id, list)
      if (dropped > 0) this.d.log?.(`[mail] too many receipts wait for ${this.peers?.machine?.(id)?.name ?? id}: the oldest ${dropped} were dropped`)
      void this.tell(id)
    }
  }

  private tellWaiting(): Untold[] {
    if (!this.peers) return []
    const waiting = this.waiting.read()
    const linked = waiting.filter((w) => this.peers?.machine?.(w.computer))
    if (linked.length < waiting.length) this.waiting.write(linked)
    for (const id of new Set(linked.map((w) => w.computer))) void this.tell(id)
    return linked
  }

  private async tell(id: string): Promise<void> {
    const m = this.peers?.machine?.(id)
    if (!m?.reachable || m.mail === false || this.telling.has(id)) return
    this.telling.add(id)
    try {
      for (let next = nextUntold(this.waiting, id, ROWS_PER_CALL); next.length > 0; next = nextUntold(this.waiting, id, ROWS_PER_CALL)) {
        const move = next.find((w) => 'move' in w)?.move
        if (move) await m.call('host.mailMove', move)
        else await m.call('host.mailRows', { rows: next.flatMap((w) => ('row' in w ? [w.row] : [])) })
        dropUntold(this.waiting, next)
        if (move) this.changed()
      }
    } catch (e) {
      this.failed(`${m.name} could not be told of a handoff or of what became of mail on another computer, and is told again later: ${errorMessage(e)}`)
    } finally {
      this.telling.delete(id)
    }
  }

  private rowMovedThere(messageId: string, recipient: string, withdrawn: boolean): RecipientRow | undefined {
    if (!withdrawn && !sideOf(recipient).endsWith('.')) return undefined
    const only = onlyOne(this.d.records.messages.recipients(messageId))
    return only && onSameComputer(only.recipient, recipient) ? only : undefined
  }

  private rename(row: RecipientRow, to: string): void {
    const told = this.d.toldAt?.get() ?? null
    if (row.settled === 'withdrawn' && row.settledAt !== null && told !== null) this.d.toldAt?.set(Math.min(told, row.settledAt))
    this.d.records.moves.renameRow(row.messageId, row.recipient, to)
  }

  protected tells(from: { hub: string } | { machine: string }, address: string | undefined): boolean {
    if (address === undefined) return false
    const r = this.route(address)
    if ('machine' in from) return r?.kind === 'machine' && r.machineId === from.machine
    return r?.kind === 'hub' && r.hubId === from.hub
  }

  passOn(messageId: string): void {
    const m = this.d.records.messages.message(messageId)
    if (m?.sender === CENTRALU) this.passSoon(m)
  }

  protected async pass(m: MailRow): Promise<void> {
    if (this.passing.has(m.id)) return void this.passAgain.add(m.id)
    this.passing.add(m.id)
    try {
      for (const row of this.d.records.messages.recipients(m.id)) {
        const r = this.route(row.recipient)
        if (!r || r.kind === 'here' || row.deliveredAt !== null) continue
        const hub = r.kind === 'hub' ? this.peers?.hub?.(r.hubId) : undefined
        const machine = r.kind === 'machine' ? this.peers?.machine?.(r.machineId) : undefined
        const peer = hub ?? machine
        if (!peer || machine?.mail === false) {
          const why = peer ? `${peer.name} takes no mail from this computer` : 'no such computer is linked'
          this.d.log?.(`[mail] a ${m.kind} to ${row.recipient} could not be passed on, as ${why}, and was dropped`)
          this.passed(row.recipient, m.id)
          continue
        }
        if (!peer.reachable) continue
        const sent = await this.ask(peer, r.kind === 'hub' ? 'hub.mail' : 'host.mail', this.frameOf(m, r, row.recipient))
        if (!sent.ok && sent.why === 'link_down') continue
        if (!sent.ok) this.d.log?.(`[mail] ${peer.name} refused the ${m.kind} ${m.id}: ${sent.text ?? sent.why}`)
        this.passed(row.recipient, m.id)
      }
    } finally {
      this.passing.delete(m.id)
      const again = this.passAgain.delete(m.id) ? this.d.records.messages.message(m.id) : undefined
      if (again) this.passSoon(again)
    }
  }

  protected passSoon(m: MailRow): void {
    this.pass(m).catch((e: unknown) => this.d.log?.(`[mail] ${m.id} could not be passed on: ${errorMessage(e)}`))
  }

  protected frameOf(m: MailRow, r: Exclude<Route, { kind: 'here' }>, recipient: string): HubMailParams | HostMailParams {
    return r.kind === 'hub'
      ? ({ sessionId: CENTRALU, to: this.asHubNames(r.hubId, recipient), text: m.body, notice: true, id: m.id } satisfies HubMailParams)
      : ({ from: CENTRALU, to: r.sessionId, text: m.body, notice: true, id: m.id } satisfies HostMailParams)
  }

  protected passed(recipient: string, messageId: string): void {
    const now = this.now()
    this.d.records.delivery.markDelivered(recipient, [messageId], now, null)
    this.d.records.delivery.markRead(recipient, [messageId], now)
  }

  protected retryOwed(): void {
    for (const recipient of this.d.records.delivery.dueRecipients()) {
      if (!this.foreign(recipient)) continue
      for (const p of this.d.records.delivery.pendingFor(recipient, Number.MAX_SAFE_INTEGER)) if (p.message.sender === CENTRALU) this.passSoon(p.message)
    }
  }
}

type RowLike = Omit<Pick<RecipientRow, 'messageId' | 'recipient' | 'deliveredAt' | 'readAt' | 'settledAt' | 'answerId' | 'releasedAt'>, never> & { settled: string | null; releasedWhy: string | null }

function stateOf(r: RowLike): MailRowState {
  return {
    messageId: r.messageId,
    recipient: r.recipient,
    deliveredAt: r.deliveredAt,
    readAt: r.readAt,
    settled: r.settled,
    settledAt: r.settledAt,
    answerId: r.answerId,
    releasedAt: r.releasedAt,
    releasedWhy: r.releasedWhy,
  }
}

function pickState(r: MailRowState): Omit<MailRowState, 'sender'> {
  return stateOf(r)
}
