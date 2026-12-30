import { closingFiles, plainLine, plainLines, type MailItem as WindowMail, type MailOpened, type MailParty, type NormalizedEvent } from '@cc/protocol'
import type { MailStore, MailRow, RecipientRow } from '../dev-services/store/mailbox.js'
import { rpcError } from '../kernel/rpc-error.js'
import { PERSON, isCentraluElsewhere, isPerson, ownSessionId, parseAddress } from '../kernel/address.js'
import type { Mailbox } from './mailbox.js'
import type { MailChange } from './mail-changes.js'
import { mailLine, relationOf, type NotedLine } from './frame.js'
import type { MailAcross } from './across.js'
import { MailRefused, mailKind, type Refusal } from './port.js'
import { owes } from './answers.js'

export type PersonHost = {
  session(address: string): { name: string; state: string | null } | undefined
  across?: Pick<MailAcross, 'foreign' | 'sendFrom'>
}

export function personSessions(
  local: (sessionId: string) => { name: string; state: string } | undefined,
  { across }: { across: Pick<MailAcross, 'hostId' | 'computerOf' | 'heardName' | 'foreignState'> },
): PersonHost['session'] {
  return (address) => {
    const id = ownSessionId(address, across.hostId)
    if (id) return local(id)
    const computer = across.computerOf(address)
    if (isPerson(address)) return { name: `The person on ${computer ?? 'another computer'}`, state: null }
    const name = across.heardName(address) || (computer && `A session on ${computer}`)
    return name ? { name, state: across.foreignState(address) ?? null } : undefined
  }
}

const FEED_PAGE = 50
const PREVIEW_CHARS = 140

const choiceTooLate = (row: RecipientRow | undefined): Error => {
  const why = row?.settled === 'answered' ? 'was already answered' : 'no longer needs an answer'
  return refusedForPerson(`This mail ${why}, so your choice was not sent.`, 'choice_needs_answer')
}

const refusedForPerson = (text: string, reason: Refusal['why']): Error => rpcError(text, 'refused', { retryable: false, data: { reason } })

const shownToPerson = (records: MailStore, m: MailRow): boolean => {
  const row = records.messages.recipient(m.id, PERSON)
  return !row || !hiddenFromPerson(row)
}

export const waitingForPerson = (records: MailStore): MailRow[] => records.messages.search({ unansweredBy: PERSON }).filter((m) => shownToPerson(records, m))

export function personsLine(m: MailRow | undefined): NotedLine | null {
  if (!m || !isPerson(m.sender)) return null
  const { line: text, mail } = mailLine([{ messageId: m.id, relation: relationOf(m.sender) }])
  return { text, mail }
}

export class MailPerson {
  private readonly answering = new Map<string, Promise<{ id: string }>>()

  constructor(
    private readonly mailbox: Pick<Mailbox, 'reply' | 'replyOf' | 'handled' | 'announce' | 'texts' | 'reads'>,
    private readonly records: MailStore,
    private readonly host: PersonHost,
  ) {}

  inbox(before?: string): { waiting: WindowMail[]; feed: WindowMail[]; older: boolean } {
    const page = this.records.messages.feedOf(PERSON, { ...(before !== undefined ? { before } : {}), limit: FEED_PAGE + 1 })
    const item = this.items()
    return {
      waiting: waitingForPerson(this.records).map(item),
      feed: page.slice(0, FEED_PAGE).filter((m) => this.shown(m)).map(item),
      older: page.length > FEED_PAGE,
    }
  }

  peek(id: string): { mail: WindowMail } {
    return { mail: this.items()(this.kept(id)) }
  }

  read(id: string): MailOpened {
    const m = this.kept(id)
    const answered = m.replyTo === null ? undefined : this.records.messages.message(m.replyTo)
    const chainOf = this.chains()
    const item = this.items(chainOf)
    const chain = chainOf(m)
    this.readBy(...chain.map((c) => c.id))
    return {
      mail: item(m),
      answers: answered ? item(answered) : null,
      replies: this.records.messages.repliesTo(m.id).map(item),
      chain: chain.map(item),
    }
  }

  async answer(id: string, text: string, choice?: number): Promise<{ id: string }> {
    const m = this.kept(id)
    const send = () => this.answerAsItStands(m, text, choice)
    const sent = this.answering.get(m.id)?.then(send, send) ?? send()
    this.answering.set(m.id, sent)
    try {
      return await sent
    } finally {
      if (this.answering.get(m.id) === sent) this.answering.delete(m.id)
    }
  }

  private async answerAsItStands(m: MailRow, text: string, choice?: number): Promise<{ id: string }> {
    const other = m.sender === PERSON ? this.records.messages.recipients(m.id)[0]?.recipient : m.sender
    const row = this.records.messages.recipient(m.id, PERSON)
    const owed = m.needsReply && owes(row)
    if (choice && !owed) throw choiceTooLate(row)
    const input = { mailId: m.id, kind: owed ? ('answer' as const) : ('note' as const), text, ...(choice ? { choice } : {}) }
    const across = this.host.across
    if (other !== undefined && across?.foreign(other)) {
      const said = this.worded(() => this.mailbox.replyOf(PERSON, input))
      const r = await across.sendFrom(PERSON, { to: other, text: said.text, ...said.wire })
      if (!r.ok) throw this.refused({ why: 'across', to: other, said: r.said })
      this.readBy(m.id)
      return { id: r.messageId }
    }
    const sent = this.worded(() => this.mailbox.reply(PERSON, input)).message.id
    this.readBy(m.id)
    return { id: sent }
  }

  done(id: string): void {
    const m = this.worded(() => this.mailbox.handled(PERSON, id)).mail
    this.readBy(m.id)
  }

  private kept(id: string): MailRow {
    const m = this.records.messages.message(id.trim())
    if (!m) throw this.refused({ why: 'unknown_message', mailId: id })
    return m
  }

  private readBy(...ids: string[]): void {
    const unread = ids.filter((id) => this.records.messages.recipient(id, PERSON)?.readAt === null)
    if (unread.length > 0 && this.records.delivery.markRead(PERSON, unread, Date.now()) > 0) this.mailbox.announce()
  }

  private chains(): (m: MailRow) => MailRow[] {
    const { messages } = this.records
    const threads = new Map<string, { mails: MailRow[]; hidden: Set<string> }>()
    return (m) => {
      const thread = threads.get(m.rootId) ?? { mails: messages.chainOf(m.rootId), hidden: new Set(messages.chainRowsOf(m.rootId, PERSON).filter(hiddenFromPerson).map((r) => r.messageId)) }
      threads.set(m.rootId, thread)
      return thread.mails.filter((c) => !thread.hidden.has(c.id) || c.id === m.id)
    }
  }

  private items(chainOf = this.chains()): (m: MailRow) => WindowMail {
    return (m) => this.item(m, chainOf(m))
  }

  private shown(m: MailRow): boolean {
    return shownToPerson(this.records, m)
  }

  private worded<T>(fn: () => T): T {
    try {
      return fn()
    } catch (e) {
      if (e instanceof MailRefused) throw this.refused(e.refusal)
      throw e
    }
  }

  private refused(r: Refusal): Error {
    return refusedForPerson(this.mailbox.texts.refused(r, this.mailbox.reads.view(PERSON)), r.why)
  }

  changeEvent(c: MailChange): Extract<NormalizedEvent, { type: 'mail_changed' }> {
    const toPerson = c.recipients.includes(PERSON)
    const arrived = c.arrived && toPerson ? this.arrival(c.messageId) : undefined
    const chain = toPerson ? undefined : this.chainOfAgents(c.messageId)
    return { type: 'mail_changed', toPerson, ...(arrived ? { arrived } : {}), ...(chain === undefined ? {} : { chain }) }
  }

  private chainOfAgents(messageId: string): string | undefined {
    const m = this.records.messages.message(messageId)
    return m && m.sender !== PERSON ? m.rootId : undefined
  }

  private arrival(messageId: string): { messageId: string; from: MailParty; needsReply: boolean; preview: string } | undefined {
    const m = this.records.messages.message(messageId)
    const row = this.records.messages.recipient(messageId, PERSON)
    if (!m || !row || m.sender === PERSON || hiddenFromPerson(row) || row.held !== null) return undefined
    return { messageId, from: this.party(m.sender), needsReply: m.needsReply, preview: plainLine(m.body, PREVIEW_CHARS) }
  }

  private item(m: MailRow, chain: readonly MailRow[]): WindowMail {
    const rows = this.records.messages.recipients(m.id)
    const mine = rows.find((r) => r.recipient === PERSON)
    const first = chain[0] ?? m
    return {
      id: m.id,
      sender: this.party(m.sender),
      to: this.party(rows[0]?.recipient ?? PERSON),
      body: m.body,
      ...(m.choices ? { choices: m.choices } : {}),
      replyTo: m.replyTo,
      choice: m.facts.choice ?? null,
      createdAt: m.createdAt,
      unread: mine !== undefined && mine.readAt === null,
      needsReply: m.needsReply && rows.some(owes),
      answered: rows.some((r) => r.answerId !== null),
      rootId: m.rootId,
      chainSize: chain.length,
      chainFirst: plainLines(first.sender === PERSON ? closingFiles({ body: first.body, choice: first.facts.choice }).text : first.body, 1, PREVIEW_CHARS),
      kind: mailKind({ message: m, answer: this.records.replies.isAnswer(m) }),
    }
  }

  private party(address: string): MailParty {
    const p = parseAddress(address)
    if (isCentraluElsewhere(address)) return { address, kind: 'centralu_elsewhere', sessionId: null, name: this.host.session(address)?.name ?? null, state: null }
    if (p?.kind === 'session') {
      const s = this.host.session(address)
      return { address, kind: 'session', sessionId: p.sessionId, name: s?.name ?? null, state: s?.state ?? null }
    }
    if (p?.kind === 'app') return { address, kind: 'app', sessionId: null, name: p.appId, state: null }
    return { address, kind: p?.kind ?? 'unknown', sessionId: null, name: null, state: null }
  }
}

function hiddenFromPerson(r: RecipientRow): boolean {
  return r.held === 'policy' || r.held === 'loop' || r.held === 'dismissed'
}
