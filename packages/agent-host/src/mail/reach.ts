import { appOf, isPerson, parseAddress, sessionAddress } from '../kernel/address.js'
import type { MailRefusal } from './rules.js'

/*
 * Who may write to whom, and which project is trusted (docs/plans/mailbox.md §7.1, §7.2), in one module so each rule has one
 * definition. The host answers what it knows (`ReachHost`); nothing here is cached, so trust read at a check is trust now.
 */

export type RefusalReason = MailRefusal

/** What this module asks of the host. A session id is the id the sessions module knows it by; an address is `session:<host>/<id>` */
export type ReachHost = {
  /** This host's id: an address names the computer its session is on, and only the sessions of this one are looked up here */
  hostId: string
  /** A session: its project, the session that started it, whether it is here (not in the trash or deleted), whether its seat has the `mail` tool, and which computer. Undefined: never here */
  session(id: string): { projectId: string | null; askedBy: string | null; here: boolean; host: 'here' | 'elsewhere'; name?: string } | undefined
  /** The session on another computer that started session `id` here (a hub's start_agent, #2520), by its address: its parent, as `askedBy` is one here */
  starterElsewhere?(id: string): string | null
  /** The Assistant's session id, or null before it exists */
  assistantId(): string | null
  /** An app of this host, by its name a person reads; undefined when it is not listed */
  appName(app: { projectId: string | null; appId: string }): string | undefined
  /** A project of this host: whether it is trusted. Undefined: this host does not know it (a deleted project) */
  project(projectId: string): { trusted: boolean; name?: string } | undefined
  /**
   * A session of another host this one reaches over a link (#2067 item 2): its name as last heard. Mail from it is taken as
   * from a session that is alive elsewhere; mail to it is the link's to carry, never written here. Undefined: not reached
   */
  foreign?(address: string): { name: string } | undefined
  /** Whether `hostId` is a hub that links this host, reachable now or not (`MailAcross.isHub`): only its person writes as the person from there (#1987) */
  hubPerson?(hostId: string): boolean
  /** How a tool prints an address, for `reader` on another computer in its terms (`SessionRefs.shown`) */
  shown(address: string, reader?: string): string
}


export type MailReach = {
  /** Why `from` may not write to `to` (§7.1), or null */
  mayWrite(from: string, to: string): RefusalReason | null
  /** Whether the project is untrusted (§7.2): none is not, a project of this host is by its flag, one this host does not know is (fail closed) */
  untrusted(projectId: string | null): boolean
  isAssistant(address: string): boolean
  /** The project id of a session address, or null for a session of none or an address that is not a session here */
  projectOf(address: string): string | null
  /** The address of the session that started this one (`askedBy`), or null */
  parentOf(address: string): string | null
  /** Whether the address is a session this host knows on another computer (a child it started on a linked machine, #2067): alive there, out of mail's reach */
  elsewhere(address: string): boolean
  /** Whether the address is a session of this host that is no longer here: in the trash or deleted */
  gone(address: string): boolean
  /** A session's name, or its shown id while the host gives none: the word a sentence to an agent uses for it */
  labelOf(address: string, reader?: string): string
  /** The id a tool prints for an address, never the address itself (remote-hub.md §3.3) */
  shownId(address: string, reader?: string): string
  /** A project's name, or its id while the host gives none */
  projectLabel(projectId: string): string
}

export function mailReach(host: ReachHost): MailReach {
  const sessionOf = (address: string) => {
    const party = parseAddress(address)
    if (party?.kind !== 'session') return undefined
    if (party.host === host.hostId) return { id: party.sessionId, info: host.session(party.sessionId) }
    const far = host.foreign?.(address)
    return far ? { id: party.sessionId, info: { projectId: null, askedBy: null, here: true, host: 'elsewhere' as const, name: far.name } } : undefined
  }
  const shownId = (address: string, reader?: string) => host.shown(address, reader)
  const untrusted = (projectId: string | null): boolean => (projectId === null ? false : !(host.project(projectId)?.trusted ?? false))

  return {
    untrusted,
    // This host's Assistant only (#2274): a session id is unique on its own host, and another computer's session may carry the same one
    isAssistant: (address) => {
      const party = parseAddress(address)
      return party?.kind === 'session' && party.host === host.hostId && host.assistantId() === party.sessionId
    },
    projectOf: (address) => sessionOf(address)?.info?.projectId ?? null,
    parentOf: (address) => {
      const s = sessionOf(address)
      const party = parseAddress(address)
      if (!s?.info || party?.kind !== 'session') return null
      if (s.info.askedBy) return sessionAddress(party.host, s.info.askedBy)
      // Only a session of this host: one of another (`foreign`) or a linked machine's that this host started reads as `elsewhere`
      return s.info.host === 'here' ? (host.starterElsewhere?.(s.id) ?? null) : null
    },
    labelOf: (address, reader) => {
      const app = appOf(address, host.hostId)
      return (app ? (host.appName(app) ?? app.appId) : sessionOf(address)?.info?.name) ?? shownId(address, reader)
    },
    shownId,
    elsewhere: (address) => sessionOf(address)?.info?.host === 'elsewhere',
    gone: (address) => {
      const s = sessionOf(address)
      return s !== undefined && s.info?.here !== true
    },
    projectLabel: (projectId) => host.project(projectId)?.name ?? projectId,

    mayWrite(from, to) {
      const f = parseAddress(from)
      const t = parseAddress(to)
      if (!f || !t) return 'bad_address'
      // The person of another host writes here only from a hub that links this one: what reads that address as the person relies on it
      if (f.kind === 'session' && isPerson(from) && host.hubPerson?.(f.host) !== true) return 'not_allowed'
      // Nobody writes to Centralu, and apps take no mail (design §7): a reply to an app's mail is stored for it to read
      if (t.kind === 'centralu' || t.kind === 'app') return 'not_allowed'
      if (t.kind === 'session' && t.host !== host.hostId) return 'elsewhere'
      const receiver = sessionOf(to)
      if (receiver) {
        if (!receiver.info?.here) return 'gone'
        if (receiver.info.host === 'elsewhere') return 'elsewhere'
      }
      if (f.kind === 'centralu' || f.kind === 'person') return null
      // An app writes to sessions only, through the broker, which decides which: the one it starts, or one that called it (design §7, §12)
      if (f.kind === 'app') return t.kind === 'session' ? null : 'not_allowed'
      // From here on the sender is a session, which must still be here
      return sessionOf(from)?.info?.here ? null : 'gone'
    },
  }
}
