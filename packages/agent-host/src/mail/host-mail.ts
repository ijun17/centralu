import { errorMessage, type SessionInfo, workTasks } from '@cc/protocol'
import { bytesText } from '../bytes-text.js'
import { labelOf } from '../sessions/transcript-view.js'
import { liveHeirOf } from '../sessions/handoff-heirs.js'
import { starterOf } from '../sessions/starter.js'
import type { StopWhy } from '../sessions/interruptions.js'
import type { Store } from '../dev-services/store.js'
import type { SessionManager } from '../sessions/manager.js'
import type { MailHooks } from '../sessions/mail-sessions.js'
import { PERSON, parseAddress, sessionAddress } from './address.js'
import { MailDelivery, type MailDeliveryOptions, type MailSessions } from './delivery.js'
import type { HandedOverMessage } from './handoff.js'
import { MessageService } from './messages.js'
import { mailReach, type MailReach } from './reach.js'
import { REFUSAL_TEXT, WARNING_TEXT, firstLineOf, hourlyKey } from './rules.js'
import { Mailbox, type StopReason } from './mailbox.js'
import { sessionMail, type SessionMailHost } from './session-mail.js'
import { MAIL_TEXTS } from '../tools/mail-tool.js'
import { SessionRefs } from './session-refs.js'
import { MailAcross } from './across.js'
import { entryOf } from './find.js'
import type { MailboxRecords } from '../dev-services/store/mailbox.js'
import { MailReminders } from './reminders.js'
import { linkedTasksOf } from './linked-tasks.js'

/**
 * What the mail of this host reads of its sessions (docs/plans/mailbox.md §16 M3a): the manager answers it in `main.ts`, and tests answer it from
 * a real manager too, so the host and its tests wire mail one way
 */
export type HostMailSessions = {
  sessionInfo(id: string): SessionInfo | undefined
  listSessions(): SessionInfo[]
  /** Whether the session has the `mail` tool: every session here does */
  canReadMail(id: string): boolean
  assistantId(): string | null
  mailSessions(): MailSessions
  /** Whether the project is trusted, read now (`ProjectRegistry.projectTrusted`, #2159) */
  projectTrusted(projectId: string): boolean
  /** A child this host started on a linked machine, with the name its mail shows (`MailSessionsView.onLinkedMachine`, #2067); none for any other id */
  onLinkedMachine?(id: string): { name: string } | undefined
  /** Whether the session's background work is known: false for an adopted process whose tool has not listed it yet (`RestartPolicy.backgroundKnown`); known when absent */
  backgroundKnown?(id: string): boolean
}

/** What the manager answers for mail (`main.ts` and the tests that run a real manager both wire mail through it) */
export function mailSessionsOf(mgr: Pick<SessionManager, 'sessionInfo' | 'listSessions' | 'assistantId' | 'mail' | 'projectRegistry'>): HostMailSessions {
  return {
    sessionInfo: (id) => mgr.sessionInfo(id),
    listSessions: () => mgr.listSessions(),
    canReadMail: (id) => mgr.mail.hasMail(id),
    assistantId: () => mgr.assistantId(),
    mailSessions: () => mgr.mail.mailSessions(),
    projectTrusted: (projectId) => mgr.projectRegistry.projectTrusted(projectId),
    onLinkedMachine: (id) => mgr.mail.onLinkedMachine(id),
    backgroundKnown: (id) => mgr.mail.backgroundKnown(id),
  }
}

export type HostMail = {
  service: MessageService
  /** The mailbox's records as the mail reads and writes them: a change to one tells `across` (#2067 item 2) */
  records: MailboxRecords
  /** Mail across linked machines (#2067 items 2 and 3): its links are given once they exist (`usePeers`) */
  across: MailAcross
  reach: MailReach
  delivery: MailDelivery
  mailbox: Mailbox
  /** What the manager hears through `mgr.mail.useMail` */
  hooks: MailHooks
  /** The step after the host's ready line: a store change made without its copy is told the person, then delivery starts. By then the host this one replaced is gone, so only one host delivers */
  afterReady(): void
}


/**
 * The mail of this host (#2633): the writer over `store.mailbox` with the one reach module, the mailbox and its rules, the delivery and the
 * reminders, the `mail` tool of each session, and the links' mail. Nothing here starts until `afterReady`
 */
export function hostMail(store: Store, sessions: HostMailSessions, opts: { hostId: string; delivery?: MailDeliveryOptions; now?: () => number }): HostMail {
  const { hostId } = opts
  const now = opts.now ?? Date.now
  const addressOf = (id: string) => sessionAddress(hostId, id)
  /** The live session that took over from a gone one by a handoff, by address; null when none */
  const heirAddress = (address: string): string | null => {
    const party = parseAddress(address)
    const heir = party?.kind === 'session' && party.host === hostId ? liveHeirOf(store, party.sessionId, (id) => sessions.sessionInfo(id) !== undefined) : null
    return heir ? addressOf(heir) : null
  }
  /** What a handoff moved, with the session a Centralu message is about as the session id the host uses (an address in the mailbox) */
  const aboutSessions = (list: HandedOverMessage[]): HandedOverMessage[] =>
    list.map(({ about, ...m }) => {
      const party = about ? parseAddress(about) : null
      return party?.kind === 'session' ? { ...m, about: party.sessionId } : m
    })
  const projects = () => store.projects.listProjects()
  // Filled once `across` exists: the reach names a session on another computer through it
  const far: { across?: MailAcross } = {}
  const records = watched(store.mailbox, () => far.across?.changed())
  const reach = mailReach({
    hostId,
    session: (id) => {
      const s = sessions.sessionInfo(id)
      // Named as `sessions` read lists it: a conversation compaction renamed goes by its first instruction
      if (s) return { projectId: s.projectId ?? null, askedBy: s.askedBy ?? null, here: true, canReadMail: sessions.canReadMail(id), host: 'here', name: labelOf(store.messages, s) }
      // A child started on a linked machine (#2067): alive there, so not gone, and refused as elsewhere until mail crosses a link. Its
      // mail to its parent here (item 1) shows it by its name on that machine
      const linked = sessions.onLinkedMachine?.(id) ?? (id.includes('.') ? far.across?.foreignName(addressOf(id)) : undefined)
      return linked ? { projectId: null, askedBy: null, here: true, canReadMail: false, host: 'elsewhere', name: linked.name } : undefined
    },
    // A session of a hub this host is linked to (#2067 item 2), by the name it was last heard by
    foreign: (address) => far.across?.foreignName(address),
    /*
     * A session a hub's session started here keeps no parent here (#2520): its start_agent task names that session, by its address there, and a handoff
     * there moves it (`host.mailMove`). Read as its parent, its replies wake the session as a parent's do (`quietAnswer`)
     */
    starterElsewhere: (id) => {
      if (!sessions.sessionInfo(id)?.startedFromHub) return null
      const sender = store.mailbox.firstTask(addressOf(id), 'start_agent')?.sender
      const party = sender ? parseAddress(sender) : null
      return sender && party?.kind === 'session' && party.host !== hostId ? sender : null
    },
    hubPerson: (hostId) => far.across?.isHub(hostId) === true,
    shown: (address, reader) => refs.shown(address, reader),
    assistantId: () => sessions.assistantId(),
    // Nothing records an app's caller before the apps' mail API (§13) but an old thread the app wrote into: its moved mail to that session
    appCalledBy: (app, sessionId) => store.mailbox.movedTo(app, addressOf(sessionId)),
    project: (projectId) => {
      const p = projects().find((x) => x.id === projectId)
      return p && { trusted: sessions.projectTrusted(projectId), name: p.name }
    },
  })
  const service = new MessageService(records, reach, { hostId, ...(opts.now ? { now: opts.now } : {}) })
  const refs = new SessionRefs({
    hostId,
    sessions: () => sessions.listSessions().map((s) => ({ id: s.id, name: s.name, project: s.projectId ?? null, state: s.state })),
    assistantId: () => sessions.assistantId(),
    computers: () => across.refComputers(),
  })
  const assistantAddress = () => {
    const id = sessions.assistantId()
    return id ? addressOf(id) : null
  }
  const mailbox = new Mailbox(records, reach, service.writes, { texts: MAIL_TEXTS, now, heirOf: heirAddress, assistant: assistantAddress })
  const across = new MailAcross({
    hostId,
    service,
    mailbox,
    records,
    reach,
    // Kept in the store: a restart tells again what was settled since every side last heard, and nothing older
    toldAt: {
      get: () => Number(store.settings.appSetting(ACROSS_TOLD_KEY)) || null,
      set: (at) => store.settings.setAppSetting(ACROSS_TOLD_KEY, String(at)),
    },
    ...(opts.now ? { now: opts.now } : {}),
    log: (line) => console.error(line),
    ownEntries: () =>
      sessions.listSessions().map((s) => entryOf(s, { address: addressOf(s.id), project: s.projectId ? reach.projectLabel(s.projectId) : null, machine: null })),
  })
  far.across = across
  // A Centralu notice to a session on the other side is passed on there (§6)
  service.onChange((c) => {
    if (c.recipients.some((r) => across.foreign(r))) void across.passOn(c.messageId)
  })
  const mailSessions = sessions.mailSessions()
  const delivery = new MailDelivery(
    records,
    mailbox,
    mailSessions,
    {
      onChange: (listener) => service.onChange((c) => listener(c.recipients)),
      address: addressOf,
      sweepStore: () => service.sweep(),
      warn: (body, dedupeKey) => void service.notice(PERSON, { body, facts: {}, dedupeKey }),
    },
    { ...(opts.now ? { now: opts.now } : {}), across: (address) => across.foreign(address), reminders: { sweep: () => reminders.sweep() }, ...opts.delivery },
  )
  const reminders = new MailReminders(mailbox, records, {
    now,
    // A session of this host; another computer's is reminded by its own host
    rest: (address) => {
      const party = parseAddress(address)
      if (party?.kind !== 'session' || party.host !== hostId || across.foreign(address)) return null
      const s = sessions.sessionInfo(party.sessionId)
      if (!s) return null
      return {
        receiver: mailSessions.receiver(party.sessionId),
        error: s.state === 'error' || (s.interruption ?? null) !== null,
        working: workTasks(s.backgroundTasks ?? []).length > 0 || sessions.backgroundKnown?.(party.sessionId) === false,
      }
    },
    remind: async (address, text) => {
      const party = parseAddress(address)
      return party?.kind === 'session' ? delivery.remind(party.sessionId, text) : false
    },
  })
  const mailHost: SessionMailHost = {
    caller: (id) => {
      const s = sessions.sessionInfo(id)
      // Its parent: the session that started it, in this project or (recorded apart) another
      const parent = s ? starterOf(store.settings, s) : null
      return s && { address: addressOf(id), askedBy: parent, fromHub: s.startedFromHub === true, byApp: !parent && Boolean(s.appId) }
    },
    assistantAddress,
    address: addressOf,
    refs,
    across,
  }
  const hooks: MailHooks = {
    address: addressOf,
    sessionGone: (id) => mailbox.stopped(addressOf(id), { why: 'archived' }),
    stopped: (id, why, error) => {
      const reason = stopReason(why, error)
      if (reason) mailbox.stopped(addressOf(id), reason)
    },
    handOver: (from, to, which, children) => {
      const moved = service.handoffs.handOver(addressOf(from), addressOf(to), which === 'all' ? 'all' : { senders: which.senders.map(addressOf) }, children.map(addressOf))
      // Tasks given across a link keep their id there: the machines are told whose they are now (#1948 step 6)
      void across.movedAcross(service.handoffs.takeMoves())
      return aboutSessions(moved)
    },
    handOverPreview: (from, to) => aboutSessions(service.handoffs.handOverPreview(addressOf(from), addressOf(to))),
    openWork: (id) => ({ unanswered: records.owedBy(addressOf(id)).flatMap((r) => records.message(r.messageId)?.body ?? []).map((b) => firstLineOf(b, 160)), owed: [] }),
    sessionChanged: (id) => delivery.poke(id),
    notice: (id, body, dedupeKey) => {
      service.notice(addressOf(id), { body, facts: {}, dedupeKey })
    },
    waiting: (id) => records.pendingFor(addressOf(id), Number.MAX_SAFE_INTEGER).length > 0,
    undelivered: (id) => records.pendingFor(addressOf(id), Number.MAX_SAFE_INTEGER).length > 0,
    // The person's warning, once a clock hour for the session, and nothing waits for it
    compactCycles: (id, count) => service.notice(PERSON, { body: WARNING_TEXT.compactCycles(service.labelOf(addressOf(id)), count), facts: { compactCycles: { session: addressOf(id), count } }, dedupeKey: hourlyKey(`compactcycles:${addressOf(id)}`, now()) }),
    turnEnded: (id) => reminders.rested(addressOf(id)),
    mailbox: (id) => sessionMail(id, mailbox, records, reach, mailHost),
    session: (id, text, reads) => refs.sessionId({ id, askedBy: sessions.sessionInfo(id)?.askedBy ?? null }, text, reads),
    withdrawMail: (fromId, toId) => {
      const [from, to] = [addressOf(fromId), addressOf(toId)]
      return records.owedBy(to).filter((r) => records.message(r.messageId)?.sender === from).reduce((n, r) => n + records.settle(r.messageId, to, 'withdrawn', now()), 0)
    },
    task: (fromId, toId, text) => mailbox.send(addressOf(fromId), { to: addressOf(toId), text, needsReply: true }).id,
    roleMoved: (to) => {
      if (service.handoffs.roleMoved(addressOf(to)) > 0) delivery.poke(to)
    },
    linkedTasks: linkedTasksOf(service, mailbox, records, across, (listener) => service.onChange(() => listener())),
    refusesDelegation: (callerId, target, call) => {
      const projectId = reach.refusesDelegation(callerId, target)
      return projectId === null ? null : `Refused (untrusted_project): ${REFUSAL_TEXT.untrusted_project(reach.projectLabel(projectId), call.target)}`
    },
  }

  return {
    service,
    records,
    across,
    reach,
    delivery,
    mailbox,
    hooks,
    afterReady: () => {
      try {
        // A step that breaks older readers ran at this start without the copy kept before it (#2304): the person hears of it once
        const skipped = store.copySkipped
        if (skipped) {
          const short = skipped.reason === 'low_disk' ? { free: bytesText(skipped.free), needed: bytesText(skipped.needed) } : null
          service.notice(PERSON, { body: WARNING_TEXT.noStoreCopy(short), facts: { storeCopySkipped: { step: skipped.step, reason: skipped.reason } }, dedupeKey: `storecopy:${skipped.step}` })
        }
      } catch (e) {
        console.error(`[mail] telling the person that the store was changed without a copy failed: ${errorMessage(e)}`)
      }
      delivery.start()
    },
  }
}

/** When what became of crossing mail was last told to every linked side (`MailAcrossDeps.toldAt`) */
const ACROSS_TOLD_KEY = 'mail.acrossToldAt'

/**
 * Why a stop ends the replies a session owed (W19): the person's Stop, a failure, a usage limit. A cut the host made (it quit, the network,
 * a lost process) is continued or found later, and ends nothing
 */
function stopReason(why: StopWhy, error: string | undefined): StopReason | null {
  if (why === 'stopped') return { why: 'person' }
  if (why === 'error') return { why: 'error', error: error ?? 'an error' }
  return why === 'limit' ? { why: 'limit' } : null
}

/** The record methods that change a row or a message: after each, the rows that crossed a link are compared again (`MailAcross.changed`) */
const MUTATORS = new Set([
  'insert', 'markAttempt', 'markDelivered', 'hold', 'letGo', 'markRead', 'release', 'closeFor', 'dismiss', 'failedTry', 'takeBack', 'undeliver',
  'markUncertain', 'markMaybeRepeated', 'deleteHeld', 'deleteRows', 'settle', 'answerHeld', 'answerDropped', 'markReleased', 'markTold',
  'moveRows', 'moveRole', 'purgeParty', 'sweep', 'mergeAcross',
])

/** The records, telling `changed` after each change (#2067 item 2): the one place every change of the mail passes */
function watched(records: MailboxRecords, changed: () => void): MailboxRecords {
  return new Proxy(records, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver)
      if (typeof value !== 'function') return value
      if (typeof key !== 'string' || !MUTATORS.has(key)) return (...args: unknown[]): unknown => Reflect.apply(value, target, args)
      return (...args: unknown[]): unknown => {
        const out: unknown = Reflect.apply(value, target, args)
        changed()
        return out
      }
    },
  })
}
