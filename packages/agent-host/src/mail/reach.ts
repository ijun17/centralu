import { appOf, isPerson, parseAddress, sessionAddress } from '../kernel/address.js'
import type { MailRefusal } from './rules.js'

export type RefusalReason = MailRefusal

export type ReachHost = {
  hostId: string
  session(id: string): { projectId: string | null; askedBy: string | null; here: boolean; host: 'here' | 'elsewhere'; name?: string } | undefined
  starterElsewhere?(id: string): string | null
  assistantId(): string | null
  appName(app: { projectId: string | null; appId: string }): string | undefined
  project(projectId: string): { trusted: boolean; name?: string } | undefined
  foreign?(address: string): { name: string } | undefined
  hubPerson?(hostId: string): boolean
  shown(address: string, reader?: string): string
}


export type MailReach = {
  mayWrite(from: string, to: string): RefusalReason | null
  untrusted(projectId: string | null): boolean
  isAssistant(address: string): boolean
  projectOf(address: string): string | null
  parentOf(address: string): string | null
  elsewhere(address: string): boolean
  gone(address: string): boolean
  labelOf(address: string, reader?: string): string
  shownId(address: string, reader?: string): string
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
      if (f.kind === 'session' && isPerson(from) && host.hubPerson?.(f.host) !== true) return 'not_allowed'
      if (t.kind === 'centralu' || t.kind === 'app') return 'not_allowed'
      if (t.kind === 'session' && t.host !== host.hostId) return 'elsewhere'
      const receiver = sessionOf(to)
      if (receiver) {
        if (!receiver.info?.here) return 'gone'
        if (receiver.info.host === 'elsewhere') return 'elsewhere'
      }
      if (f.kind === 'centralu' || f.kind === 'person') return null
      if (f.kind === 'app') return t.kind === 'session' ? null : 'not_allowed'
      return sessionOf(from)?.info?.here ? null : 'gone'
    },
  }
}
