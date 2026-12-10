import { HubMethods, errorMessage, sameApp, type SessionInfo } from '@cc/protocol'
import { bytesText } from '../kernel/bytes-text.js'
import type { SessionAppWiring, SessionRecord, SessionTable, StopWhy } from '../sessions/port.js'
import type { SessionRemote } from '../sessions/remote/port.js'
import type { SessionProjects } from '../projects/port.js'
import type { Store } from '../dev-services/store.js'
import type { MailHooks, MailSessionsView } from './mail-sessions.js'
import { PERSON, appAddress, parseAddress, sessionAddress } from '../kernel/address.js'
import { notice } from '../kernel/notice.js'
import { MailDelivery, type MailDeliveryOptions, type MailSessions } from './delivery.js'
import { mailReach, type MailReach } from './reach.js'
import { WARNING_TEXT, hourlyKey } from './rules.js'
import { firstLineOf } from '../kernel/quoting.js'
import { Mailbox } from './mailbox.js'
import type { MailTexts, StopReason } from './mail-texts.js'
import { localMail } from './local-mail.js'
import { mailPorts } from './mail-ports.js'
import { remoteMail } from './remote-mail.js'
import type { MailPort } from './port.js'
import { ShownIds } from './shown-ids.js'
import { readCall, type ReverseCallTable } from '../links/reverse-calls.js'
import { MailAcross } from './across.js'
import { entryOf } from './find.js'
import type { MailStore } from '../dev-services/store/mailbox.js'
import { MailReminders } from './reminders.js'

/**
 * What the mail of this host reads of its sessions (docs/plans/mailbox.md §16 M3a): the sessions answer it (`mailSessionsOf`), and tests answer
 * it from real sessions too, so the host and its tests wire mail one way
 */
export type HostMailSessions = {
  sessionInfo(id: string): SessionInfo | undefined
  /** A session's name as the sessions tool lists it (`SessionRecord.labelOf`) */
  labelOf(s: SessionInfo): string
  listSessions(): SessionInfo[]
  assistantId(): string | null
  mailSessions(): MailSessions
  /** Whether the project is trusted, read now (`ProjectRegistry.projectTrusted`, #2159) */
  projectTrusted(projectId: string): boolean
  /** A child this host started on a linked machine, with the name its mail shows (`MailSessionsView.onLinkedMachine`, #2067); none for any other id */
  onLinkedMachine?(id: string): { name: string } | undefined
  /** An app of this host by the name a person reads (`MailReach.labelOf`); undefined when it is not listed */
  appName?(app: { projectId: string | null; appId: string }): string | undefined
  /** The session here an id names as another computer shows it, whole or short (`LinkedHost.sharedId`); else the word */
  sharedId?(word: string): string
}

/** The members of the session core and its neighbours that mail's sessions are read from (the sessions module holds them), by their ports */
export type MailSessionsSource = {
  readonly table: Pick<SessionTable, 'sessionInfo' | 'listSessions' | 'assistantId'>
  readonly record: Pick<SessionRecord, 'labelOf'>
  readonly mail: { readonly view: Pick<MailSessionsView, 'mailSessions' | 'onLinkedMachine'> }
  readonly projects: { readonly registry: Pick<SessionProjects['registry'], 'projectTrusted'> }
  readonly apps: Pick<SessionAppWiring, 'appsHub'>
  readonly remote: { readonly linkedHost: Pick<SessionRemote['linkedHost'], 'sharedId'> }
}

/** What the sessions answer for mail (the assembly and the tests that run real sessions both wire mail through it) */
export function mailSessionsOf(mgr: MailSessionsSource): HostMailSessions {
  return {
    sessionInfo: (id) => mgr.table.sessionInfo(id),
    labelOf: (s) => mgr.record.labelOf(s),
    listSessions: () => mgr.table.listSessions(),
    assistantId: () => mgr.table.assistantId(),
    mailSessions: () => mgr.mail.view.mailSessions(),
    projectTrusted: (projectId) => mgr.projects.registry.projectTrusted(projectId),
    onLinkedMachine: (id) => mgr.mail.view.onLinkedMachine(id),
    appName: (app) => mgr.apps.appsHub?.rt.list().find((a) => !a.machine && sameApp(a, app))?.name ?? undefined,
    sharedId: (word) => mgr.remote.linkedHost.sharedId(word),
  }
}

export type HostMail = {
  /** The mailbox's records as the mail reads and writes them: a change to one tells `across` (#2067 item 2) */
  records: MailStore
  /** Mail across linked machines (#2067 items 2 and 3): its links are given once they exist (`linkUp`) */
  across: MailAcross
  reach: MailReach
  delivery: MailDelivery
  mailbox: Mailbox
  /** What the sessions hear through `MailSessionsView.hooks` */
  hooks: MailHooks
  /** The step after the host's ready line: a store change made without its copy is told the person, then delivery starts. By then the host this one replaced is gone, so only one host delivers */
  afterReady(): void
}

/**
 * The mail of this host (#2633): the writer over `store.mailbox` with the one reach module, the mailbox and its rules, the delivery and the
 * reminders, the `mail` tool of each session, and the links' mail. Nothing here starts until `afterReady`
 */
export function hostMail(store: Store, sessions: HostMailSessions, opts: { hostId: string; texts: MailTexts; delivery?: MailDeliveryOptions; now?: () => number }): HostMail {
  const { hostId } = opts
  const now = opts.now ?? Date.now
  const addressOf = (id: string) => sessionAddress(hostId, id)
  /** The live session that took over from a gone one by a handoff, by address; null when none */
  const heirAddress = (address: string): string | null => {
    const party = parseAddress(address)
    const heir = party?.kind === 'session' && party.host === hostId ? store.handoffs.liveHeir(party.sessionId, (id) => sessions.sessionInfo(id) !== undefined) : null
    return heir ? addressOf(heir) : null
  }
  const projects = () => store.projects.listProjects()
  // Filled once `across` exists: the reach names a session on another computer through it
  const far: { across?: MailAcross } = {}
  const records = watched(store.mailbox, () => far.across?.changed())
  const reach = mailReach({
    hostId,
    session: (id) => {
      const s = sessions.sessionInfo(id)
      // Named as `sessions` read lists it: a conversation compaction renamed goes by its first instruction
      if (s) return { projectId: s.projectId ?? null, askedBy: s.askedBy ?? null, here: true, host: 'here', name: sessions.labelOf(s) }
      // A child started on a linked machine (#2067): alive there, so not gone, and refused as elsewhere until mail crosses a link. Its
      // mail to its parent here (item 1) shows it by its name on that machine
      const linked = sessions.onLinkedMachine?.(id) ?? (id.includes('.') ? far.across?.foreignName(addressOf(id)) : undefined)
      return linked ? { projectId: null, askedBy: null, here: true, host: 'elsewhere', name: linked.name } : undefined
    },
    // A session of a hub this host is linked to (#2067 item 2), by the name it was last heard by
    foreign: (address) => far.across?.foreignName(address),
    /*
     * A session a hub's session started here keeps no parent here (#2520): its start_agent task names that session, by its address there, and a handoff
     * there moves it (`host.mailMove`). Read as its parent, its replies wake the session as a parent's do (`quietAnswer`)
     */
    starterElsewhere: (id) => {
      if (!sessions.sessionInfo(id)?.startedFromHub) return null
      const sender = store.mailbox.messages.firstOf(addressOf(id), 'start_agent')?.sender
      const party = sender ? parseAddress(sender) : null
      return sender && party?.kind === 'session' && party.host !== hostId ? sender : null
    },
    hubPerson: (hostId) => far.across?.isHub(hostId) === true,
    shown: (address, reader) => refs.shown(address, reader),
    assistantId: () => sessions.assistantId(),
    appName: (app) => sessions.appName?.(app),
    project: (projectId) => {
      const p = projects().find((x) => x.id === projectId)
      return p && { trusted: sessions.projectTrusted(projectId), name: p.name }
    },
  })
  const refs = new ShownIds({ hostId, computers: () => across.refComputers() })
  const assistantAddress = () => {
    const id = sessions.assistantId()
    return id ? addressOf(id) : null
  }
  const mailbox = new Mailbox(records, reach, { hostId, texts: opts.texts, ...(opts.now ? { now: opts.now } : {}), heirOf: heirAddress, assistant: assistantAddress })
  const across = new MailAcross({
    hostId,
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
    sharedId: (word) => sessions.sharedId?.(word) ?? word,
    ownEntries: () =>
      sessions.listSessions().map((s) => entryOf(s, { address: addressOf(s.id), project: s.projectId ? reach.projectLabel(s.projectId) : null, machine: null })),
  })
  far.across = across
  across.tellUnsent()
  // A Centralu notice to a session on the other side is passed on there (§6)
  mailbox.onChange((c) => {
    if (c.recipients.some((r) => across.foreign(r))) void across.passOn(c.messageId)
  })
  const live = sessions.mailSessions()
  /*
   * A session the person or a session stopped, not run since (owner 12-06): kept in the store across a host swap, on the mailbox's clock, so what
   * waited at the stop and its reminders wait (`ReceiverState.stoppedAt`). A turn opening or an archive clears it; purge deletes it by its shape (`SESSION_SETTING_OF`, store/trash.ts)
   */
  const stoppedKey = (sessionId: string) => `mail_stopped:${sessionId}`
  const mailSessions: MailSessions = {
    receiver: (id) => {
      const r = live.receiver(id)
      const at = Number(store.settings.appSetting(stoppedKey(id)) ?? NaN)
      return r.kind === 'ready' && Number.isFinite(at) ? { ...r, stoppedAt: at } : r
    },
    deliver: (id, input, late) => live.deliver(id, input, late),
    note: (id, text) => live.note(id, text),
  }
  const delivery = new MailDelivery(
    records,
    mailbox,
    mailSessions,
    {
      onChange: (listener) => mailbox.onChange((c) => listener(c.recipients)),
      address: addressOf,
      sweepStore: () => mailbox.sweep(),
      warn: (body, dedupeKey) => void mailbox.notice(PERSON, { body, facts: {}, dedupeKey }),
    },
    { ...(opts.now ? { now: opts.now } : {}), across: (address) => across.foreign(address), reminders: { sweep: () => reminders.sweep() }, ...opts.delivery },
  )
  const reminders = new MailReminders(mailbox, records, {
    now,
    // A session of this host; another computer's is reminded by its own host
    rest: (address) => {
      const party = parseAddress(address)
      if (party?.kind !== 'session' || party.host !== hostId || across.foreign(address)) return null
      return sessions.sessionInfo(party.sessionId) ? { receiver: mailSessions.receiver(party.sessionId) } : null
    },
    remind: async (address, text) => {
      const party = parseAddress(address)
      return party?.kind === 'session' ? delivery.remind(party.sessionId, text) : false
    },
  })
  const mail: MailPort = mailPorts(localMail(mailbox, addressOf), remoteMail(across, records.messages, addressOf), {
    caller: (id) => {
      const s = sessions.sessionInfo(id)
      // Its parent: the session that started it, in this project or (recorded apart) another
      const parent = s ? (s.askedBy ?? null) : null
      return s && { askedBy: parent, fromHub: s.startedFromHub === true, app: (!parent && s.appId) || null }
    },
    assistantAddress,
    address: addressOf,
    records: records.messages,
    across,
  })
  const hooks: MailHooks = {
    address: addressOf,
    sessionGone: (id, how) => {
      // A restored session gets what waited for it, as before (owner 12-06)
      store.settings.deleteAppSetting(stoppedKey(id))
      mailbox.owed.stopped(addressOf(id), { why: how.deleted ? 'deleted' : 'archived' })
      if (!how.heir) mailbox.owed.senderArchived(addressOf(id))
    },
    runs: (id) => store.settings.deleteAppSetting(stoppedKey(id)),
    stopped: (id, why, error, by) => {
      if (why === 'stopped') store.settings.setAppSetting(stoppedKey(id), String(now()))
      const reason = by !== undefined && why === 'stopped' ? { why: 'stoppedBy' as const, by } : stopReason(why, error)
      if (reason) mailbox.owed.stopped(addressOf(id), reason)
    },
    handOver: (from, to, which, children) => {
      const moved = mailbox.handoffs.handOver(addressOf(from), addressOf(to), which === 'all' ? 'all' : { senders: which.senders.map(addressOf) }, children.map(addressOf))
      // Tasks given across a link keep their id there: the machines are told whose they are now (#1948 step 6)
      void across.movedAcross(mailbox.handoffs.takeMoves())
      return moved
    },
    handOverPreview: (from, to) => mailbox.handoffs.handOverPreview(addressOf(from), addressOf(to)),
    openWork: (id) => records.replies.owedBy(addressOf(id)).flatMap((r) => records.messages.message(r.messageId)?.body ?? []).map((b) => firstLineOf(b, 160)),
    sessionChanged: (id) => delivery.poke(id),
    notice: (id, text) => void mailbox.notice(addressOf(id), { body: notice(text), facts: {} }),
    waiting: (id) => records.delivery.pendingFor(addressOf(id), Number.MAX_SAFE_INTEGER).length > 0,
    // The person's warning, once a clock hour for the session, and nothing waits for it
    compactCycles: (id, count) => mailbox.notice(PERSON, { body: WARNING_TEXT.compactCycles(mailbox.labelOf(addressOf(id)), count), facts: { compactCycles: { session: addressOf(id), count } }, dedupeKey: hourlyKey(`compactcycles:${addressOf(id)}`, now()) }),
    turnEnded: (id) => reminders.rested(addressOf(id)),
    mail,
    task: (fromId, toId, text) => mailbox.send(addressOf(fromId), { to: addressOf(toId), text, needsReply: true }).id,
    appMail: (app, toId, m) => mailbox.send(appAddress(hostId, app.projectId, app.appId), { to: addressOf(toId), ...m }).id,
    appAnswers: (app, mailId) => mailbox.reads.appAnswers(appAddress(hostId, app.projectId, app.appId), mailId),
    roleMoved: (to) => {
      if (mailbox.handoffs.roleMoved(addressOf(to)) > 0) delivery.poke(to)
    },
    linkedMail: {
      send: (callerId, childId, text) => across.send(callerId, { to: addressOf(childId), text, needsReply: true }),
      gone: (childId) => mailbox.owed.stopped(addressOf(childId), { why: 'deleted' }),
    },
  }

  return {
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
          mailbox.notice(PERSON, { body: WARNING_TEXT.noStoreCopy(short), facts: { storeCopySkipped: { step: skipped.step, reason: skipped.reason } }, dedupeKey: `storecopy:${skipped.step}` })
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

/** The record methods that may change a field of a row that crosses a link (`MailRowState`): after each, `MailAcross.changed` compares those rows again */
const MUTATORS = new Set([
  'insert', 'markAttempt', 'markDelivered', 'markRead', 'failedTry', 'takeBack', 'undeliver', 'deleteRows', 'settle', 'handledWhy', 'answerHeld',
  'answerDropped', 'markReleased', 'moveRows', 'moveRole', 'purgeParty', 'sweep', 'mergeAcross',
])

/** The records, telling `changed` after each change (#2067 item 2): the one place every change of the mail passes */
function watched(records: MailStore, changed: () => void): MailStore {
  const watch = <T extends object>(repository: T): T =>
    new Proxy(repository, {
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
  // Written out, not spread: a repository added to MailStore fails the type check here until it is watched
  return { messages: watch(records.messages), delivery: watch(records.delivery), replies: watch(records.replies), moves: watch(records.moves), transaction: (fn) => records.transaction(fn) }
}

/**
 * Mail's calls from a linked machine (#2067, docs/plans/linked-mail.md §5 and §6), for the link's table (`ReverseCallTable`):
 * every agent may mail every other, whichever machine each runs on (owner decision 2026-11-09). The machine's sessions are
 * named by the link's machine, never by what the call says (`MailAcross.fromMachine`)
 */
export function mailReverse(reverse: Pick<ReverseCallTable, 'onReverse'>, across: Pick<MailAcross, 'fromMachine' | 'rows'>): void {
  reverse.onReverse('mail', {
    'hub.mail': (machine, params) => across.fromMachine(machine, readCall(HubMethods['hub.mail'].params.safeParse(params))),
    'hub.mailRows': async (machine, params) => {
      await across.rows(readCall(HubMethods['hub.mailRows'].params.safeParse(params)).rows, { machine: machine.id })
      return { ok: true }
    },
  })
}
