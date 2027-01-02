import { HubMethods, errorMessage, linksReport, sameApp, type SessionInfo } from '@cc/protocol'
import { bytesText } from '../kernel/bytes-text.js'
import type { SessionAppWiring, SessionRecord, SessionsPort, SessionTable, StopWhy } from '../sessions/port.js'
import type { SessionRemote } from '../sessions/remote/port.js'
import type { SessionProjects } from '../projects/port.js'
import type { Store } from '../dev-services/store.js'
import type { MailHooks, MailSessionsView } from './mail-sessions.js'
import { personsLine, waitingForPerson } from './person.js'
import { PERSON, appAddress, isPerson, ownSessionId, parseAddress, sessionAddress } from '../kernel/address.js'
import { notice } from '../kernel/notice.js'
import { MailDelivery, type MailDeliveryOptions, type MailSessions } from './delivery.js'
import { mailReach, type MailReach } from './reach.js'
import { WARNING_TEXT, hourlyKey } from './rules.js'
import { firstLineOf } from '../kernel/quoting.js'
import { Mailbox } from './mailbox.js'
import type { MailTexts, StopReason } from './mail-texts.js'
import { localMail } from './local-mail.js'
import { mailPorts } from './mail-ports.js'
import { laterOf, owedAbove, owes, stillOwed } from './answers.js'
import { remoteMail } from './remote-mail.js'
import type { MailPort } from './port.js'
import { ShownIds } from './shown-ids.js'
import { readCall, type ReverseCallTable } from '../links/reverse-calls.js'
import { MailAcross } from './across.js'
import type { MailFacts, MailStore } from '../dev-services/store/mailbox.js'
import { MailReminders } from './reminders.js'
import { Schedules } from './schedules.js'
import type { ScheduleSessions } from './schedule-runs.js'

export type HostMailSessions = {
  sessionInfo(id: string): SessionInfo | undefined
  labelOf(s: SessionInfo): string
  listSessions(): SessionInfo[]
  assistantId(): string | null
  mailSessions(): MailSessions
  projectTrusted(projectId: string): boolean
  onLinkedMachine?(id: string): { name: string } | undefined
  appName?(app: { projectId: string | null; appId: string }): string | undefined
  sharedId?(word: string): string | null
  signedOut?(id: string): Promise<string | null>
  schedules: ScheduleSessions
}

export type MailSessionsSource = {
  readonly table: Pick<SessionTable, 'sessionInfo' | 'listSessions' | 'assistantId'>
  readonly record: Pick<SessionRecord, 'labelOf'>
  readonly mail: { readonly view: Pick<MailSessionsView, 'mailSessions' | 'onLinkedMachine'> }
  readonly projects: { readonly registry: Pick<SessionProjects['registry'], 'projectTrusted'> }
  readonly apps: Pick<SessionAppWiring, 'appsHub' | 'callFor'>
  readonly remote: { readonly linkedHost: Pick<SessionRemote['linkedHost'], 'sharedId'>; across(): Pick<SessionsPort, 'start'> }
  readonly children: Pick<ScheduleSessions, 'startForPerson'>
  readonly archive: { readonly trash: Pick<ScheduleSessions, 'archiveIfAtRest'> }
  readonly signIns: { signedOut(sessionId: string): Promise<string | null> }
}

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
    signedOut: (id) => mgr.signIns.signedOut(id),
    schedules: {
      startAs: (caller, asked) => mgr.remote.across().start(caller, asked),
      startForPerson: (projectId, task) => mgr.children.startForPerson(projectId, task),
      archiveIfAtRest: (id) => mgr.archive.trash.archiveIfAtRest(id),
      callApp: (maker, { miniapp, tool, input }) => mgr.apps.callFor(maker, miniapp, tool, input ?? {}),
    },
  }
}

export type HostMail = {
  records: MailStore
  across: MailAcross
  reach: MailReach
  delivery: MailDelivery
  mailbox: Mailbox
  schedules: Schedules
  hooks: MailHooks
  sent: {
    linksReport: (sessionId: string, written: string) => boolean
    hear: (listener: (sessionId: string, text: string) => void) => void
  }
  afterReady(): void
}

export function hostMail(store: Store, sessions: HostMailSessions, opts: { hostId: string; texts: MailTexts; delivery?: MailDeliveryOptions; now?: () => number; schedulesChanged?: () => void }): HostMail {
  const { hostId } = opts
  const now = opts.now ?? Date.now
  const addressOf = (id: string) => sessionAddress(hostId, id)
  const heirAddress = (address: string): string | null => {
    const party = parseAddress(address)
    const heir = party?.kind === 'session' && party.host === hostId ? store.handoffs.liveHeir(party.sessionId, (id) => sessions.sessionInfo(id) !== undefined) : null
    return heir ? addressOf(heir) : null
  }
  const projects = () => store.projects.listProjects()
  const far: { across?: MailAcross } = {}
  const records = store.mailbox
  records.tellChanges(() => far.across?.changed())
  const reach = mailReach({
    hostId,
    session: (id) => {
      const s = sessions.sessionInfo(id)
      if (s) return { projectId: s.projectId ?? null, askedBy: s.askedBy ?? null, here: true, host: 'here', name: sessions.labelOf(s) }
      const linked = sessions.onLinkedMachine?.(id) ?? (id.includes('.') ? far.across?.foreignName(addressOf(id)) : undefined)
      return linked ? { projectId: null, askedBy: null, here: true, host: 'elsewhere', name: linked.name } : undefined
    },
    foreign: (address) => far.across?.foreignName(address),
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
  records.tellRemovals(() => mailbox.announce())
  const signedOut = async (address: string): Promise<string | null> => {
    const id = ownSessionId(address, hostId)
    return id ? ((await sessions.signedOut?.(id)) ?? null) : null
  }
  const across = new MailAcross({
    hostId,
    mailbox,
    records,
    reach,
    toldAt: {
      get: () => Number(store.settings.appSetting(ACROSS_TOLD_KEY)) || null,
      set: (at) => store.settings.setAppSetting(ACROSS_TOLD_KEY, String(at)),
    },
    settings: store.settings,
    signedOut,
    ...(opts.now ? { now: opts.now } : {}),
    log: (line) => console.error(line),
    sharedId: (word) => (sessions.sharedId ? sessions.sharedId(word) : word),
  })
  far.across = across
  const warnHere = (text: (computer: string) => string, dedupeKey: string, facts: MailFacts = {}) => mailbox.notice(PERSON, { body: text('this computer'), facts, dedupeKey })
  const warn = (text: (computer: string) => string, dedupeKey: string, facts: MailFacts = {}): void => {
    warnHere(text, dedupeKey, facts)
    across.tellHubs(text, dedupeKey)
  }
  mailbox.onChange((c) => {
    if (c.recipients.some((r) => across.foreign(r))) across.passOn(c.messageId)
  })
  const live = sessions.mailSessions()
  const stoppedKey = (sessionId: string) => `mail_stopped:${sessionId}`
  const mailSessions: MailSessions = {
    receiver: (id) => {
      const r = live.receiver(id)
      const at = Number(store.settings.appSetting(stoppedKey(id)) ?? NaN)
      return r.kind === 'ready' && Number.isFinite(at) ? { ...r, stoppedAt: at } : r
    },
    deliver: (id, input, late) => live.deliver(id, input, late),
    note: (id, line) => live.note(id, line),
  }
  const delivery: MailDelivery = new MailDelivery(
    records,
    mailbox,
    mailSessions,
    {
      onChange: (listener) =>
        mailbox.onChange((c) => {
          listener(c.recipients)
          const line = c.arrived ? personsLine(records.messages.message(c.messageId)) : null
          if (line) for (const r of c.recipients) live.note(ownSessionId(r, hostId) ?? '', line)
        }),
      address: addressOf,
      sweepStore: () => void mailbox.sweep().catch((e: unknown) => console.error(`[mail] removing old mail failed; the next sweep goes on with it: ${errorMessage(e)}`)),
      warn: (text, dedupeKey, pair = []) => void (pair.some((address) => across.foreign(address)) ? warnHere : warn)(text, dedupeKey),
    },
    {
      ...(opts.now ? { now: opts.now } : {}),
      across: (address) => across.foreign(address),
      sweeps: [
        ["the reminders' sweep", () => reminders.sweep()],
        ['telling other computers again', () => across.retryUntold()],
        ['starting what is scheduled', () => schedules.sweep()],
      ],
      ...opts.delivery,
    },
  )
  const reminders = new MailReminders(mailbox, records, {
    now,
    away: (address) => across.away(address),
    markedLater: (address, askId) => (laterOf(records, askId, address)?.until ?? 0) > now(),
    sweepEveryMs: delivery.sweepEveryMs,
    personWroteSince: (address, since) => {
      const party = parseAddress(address)
      return party?.kind === 'session' && store.messages.personWroteSince(party.sessionId, since, 'an answer')
    },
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
  const ports = mailPorts(localMail(mailbox, addressOf), remoteMail(across, mailbox, addressOf), {
    caller: (id) => {
      const s = sessions.sessionInfo(id)
      const parent = s ? (s.askedBy ?? null) : null
      return s && { askedBy: parent, fromHub: s.startedFromHub === true, app: (!parent && s.appId) || null }
    },
    assistantAddress,
    address: addressOf,
    records: records.messages,
    across,
    note: (id, line) => live.note(id, line),
    stillOwed: (reader, other, rootId) => stillOwed(records, reader, other, rootId),
    owedAbove: (reader, mailId) => {
      const m = records.messages.message(mailId)
      return m ? owedAbove(records, reader, m) : null
    },
    answersLater: (reader, askId) => records.replies.remindOnceMore(askId, reader),
    now,
    signedOut,
  })
  const schedules = new Schedules({
    hostId,
    now,
    settings: store.settings,
    mailbox,
    records,
    mail: ports,
    sessions: sessions.schedules,
    session: (id) => sessions.sessionInfo(id),
    receiver: (id) => mailSessions.receiver(id),
    parentOf: (address) => reach.parentOf(address),
    hears: (person) => {
      const party = parseAddress(person)
      return party?.kind === 'person' || (party?.kind === 'session' && across.isHub(party.host))
    },
    assistantId: () => sessions.assistantId(),
    personWroteSince: (id, since) => store.messages.personWroteSince(id, since, 'taking part'),
    labelOf: (address) => reach.labelOf(address),
    foreign: (address) => across.foreign(address),
    projectName: (id) => projects().find((p) => p.id === id)?.name,
    appName: (app) => sessions.appName?.(app),
    changed: () => opts.schedulesChanged?.(),
  })
  const mail: MailPort = { ...ports, schedules: schedules.agents }
  const hooks: MailHooks = {
    address: addressOf,
    ownIds: () => {
      const c = across.refComputers()
      return [c.label(), ...c.hubs().map((h) => h.you)].filter((id): id is string => id !== null)
    },
    hubs: () => across.refComputers().hubs(),
    sessionGone: (id, how) => {
      store.settings.deleteAppSetting(stoppedKey(id))
      mailbox.owed.stopped(addressOf(id), { why: how.deleted ? 'deleted' : 'archived' })
      if (!how.heir) mailbox.owed.senderArchived(addressOf(id))
      schedules.sessionGone(id)
    },
    runs: (id) => store.settings.deleteAppSetting(stoppedKey(id)),
    stopped: (id, why, error, by, at = now()) => {
      if (why === 'no_start') return mailbox.owed.cannotStart(addressOf(id), error ?? 'unknown reason')
      if (why === 'stopped') store.settings.setAppSetting(stoppedKey(id), String(at))
      const reason = by !== undefined && why === 'stopped' ? { why: 'stoppedBy' as const, by } : stopReason(why, error)
      if (reason) mailbox.owed.stopped(addressOf(id), reason, at)
    },
    handOver: (from, to, which, children) => {
      const moved = mailbox.handoffs.handOver(addressOf(from), addressOf(to), which === 'all' ? 'all' : { senders: which.senders.map(addressOf) }, children.map(addressOf))
      across.movedAcross(mailbox.handoffs.takeMoves())
      return moved
    },
    handOverPreview: (from, to) => mailbox.handoffs.handOverPreview(addressOf(from), addressOf(to)),
    openWork: (id) => records.replies.owedBy(addressOf(id)).flatMap((r) => records.messages.message(r.messageId)?.body ?? []).map((b) => firstLineOf(b, 160)),
    lostWith: (id) => ({
      questions: records.messages.search({ unansweredFrom: addressOf(id) }).filter((m) => records.messages.recipients(m.id).some((r) => isPerson(r.recipient) && owes(r))).map((m) => firstLineOf(m.body, 160)),
      schedules: schedules.endingWith(id).map((text) => firstLineOf(text, 160)),
    }),
    schedulesMove: (from, to) => schedules.moved(from, to),
    projectGone: (projectId) => schedules.projectGone(projectId),
    sessionChanged: (id) => delivery.poke(id),
    notice: (id, text, dedupeKey) => void mailbox.notice(addressOf(id), { body: notice(text), facts: {}, ...(dedupeKey ? { dedupeKey } : {}) }),
    opening: (id, body) => void mailbox.notice(addressOf(id), { body, facts: { opening: true } }),
    waiting: (id) => records.delivery.pendingFor(addressOf(id), Number.MAX_SAFE_INTEGER).length > 0,
    asksPerson: () =>
      new Set(
        waitingForPerson(records).flatMap((m) => ownSessionId(m.sender, hostId) ?? []),
      ),
    compactCycles: (id, count) => warn(() => WARNING_TEXT.compactCycles(mailbox.labelOf(addressOf(id)), count), hourlyKey(`compactcycles:${addressOf(id)}`, now()), { compactCycles: { session: addressOf(id), count } }),
    signInLost: (tool, words, since) => warn((computer) => WARNING_TEXT.signInLost(words, computer), `signinlost:${tool}:${since}`),
    tellAssistant: (text, dedupeKey) => {
      const assistant = assistantAddress()
      if (assistant) void mailbox.notice(assistant, { body: notice(text), facts: {}, dedupeKey })
    },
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
      gone: (childId) => {
        mailbox.owed.stopped(addressOf(childId), { why: 'deleted' })
        schedules.sessionGone(childId)
      },
    },
  }

  return {
    records,
    across,
    reach,
    delivery,
    mailbox,
    schedules,
    hooks,
    sent: {
      linksReport: (id, written) => records.messages.sentTexts(addressOf(id), written).some((text) => linksReport(text, written)),
      hear: (listener) =>
        void mailbox.onChange((c) => {
          const mail = c.arrived ? records.messages.message(c.messageId) : undefined
          const from = mail && ownSessionId(mail.sender, hostId)
          if (mail && from) listener(from, mail.body)
        }),
    },
    afterReady: () => {
      try {
        const skipped = store.copySkipped
        if (skipped) {
          const short = skipped.reason === 'low_disk' ? { free: bytesText(skipped.free), needed: bytesText(skipped.needed) } : null
          warn((computer) => WARNING_TEXT.noStoreCopy(short, computer), `storecopy:${skipped.step}`, { storeCopySkipped: { step: skipped.step, reason: skipped.reason } })
        }
      } catch (e) {
        console.error(`[mail] telling the person that the store was changed without a copy failed: ${errorMessage(e)}`)
      }
      delivery.start()
    },
  }
}

const ACROSS_TOLD_KEY = 'mail.acrossToldAt'

function stopReason(why: StopWhy, error: string | undefined): StopReason | null {
  if (why === 'stopped') return { why: 'person' }
  if (why === 'error') return { why: 'error', error: error ?? 'an error' }
  return why === 'limit' ? { why: 'limit' } : null
}

export function mailReverse(reverse: Pick<ReverseCallTable, 'onReverse'>, across: Pick<MailAcross, 'fromMachine' | 'rows'>): void {
  reverse.onReverse('mail', {
    'hub.mail': (machine, params) => across.fromMachine(machine, readCall(HubMethods['hub.mail'].params.safeParse(params))),
    'hub.mailRows': async (machine, params) => {
      await across.rows(readCall(HubMethods['hub.mailRows'].params.safeParse(params)).rows, { machine: machine.id })
      return { ok: true }
    },
  })
}
