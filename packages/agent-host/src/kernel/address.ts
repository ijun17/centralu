const SEGMENT = '[A-Za-z0-9][A-Za-z0-9._~-]{0,63}'
const SESSION_RE = new RegExp(`^session:(${SEGMENT})/(${SEGMENT})$`)
const APP_RE = new RegExp(`^(?:app|miniapp):(${SEGMENT})/(${SEGMENT})/(${SEGMENT})$`)

export const PERSON = 'person'
export const CENTRALU = 'centralu'
export const ROLE_WORDS = ['assistant', 'parent', PERSON] as const
export type RoleWord = (typeof ROLE_WORDS)[number]

export type Party =
  | { kind: 'session'; host: string; sessionId: string }
  | { kind: 'app'; host: string; projectId: string; appId: string }
  | { kind: 'person' }
  | { kind: 'centralu' }

export const PERSON_ID = 'person'

export function isPerson(address: string): boolean {
  if (address === PERSON) return true
  const p = parseAddress(address)
  return p?.kind === 'session' && p.sessionId === PERSON_ID
}

export function isCentraluElsewhere(address: string): boolean {
  const p = parseAddress(address)
  return p?.kind === 'session' && p.sessionId.endsWith(`.${CENTRALU}`)
}

export function senderKind(address: string): Party['kind'] | undefined {
  return isPerson(address) ? 'person' : parseAddress(address)?.kind
}

const SESSION_ID_RE = new RegExp(`^${SEGMENT}$`)

export function isSessionId(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID_RE.test(id)
}

export function sessionAddress(host: string, sessionId: string): string {
  return checked(`session:${host}/${sessionId}`)
}

const USER_FOLDER = 'user'

export function appAddress(host: string, projectId: string | null, appId: string): string {
  return checked(`app:${host}/${projectId ?? USER_FOLDER}/${appId}`)
}

export function appOf(address: string, host: string): { projectId: string | null; appId: string } | null {
  const p = parseAddress(address)
  return p?.kind === 'app' && p.host === host ? { projectId: p.projectId === USER_FOLDER ? null : p.projectId, appId: p.appId } : null
}

export function parseAddress(address: string): Party | null {
  if (address === PERSON) return { kind: 'person' }
  if (address === CENTRALU) return { kind: 'centralu' }
  const [, host, sessionId] = SESSION_RE.exec(address) ?? []
  if (host !== undefined && sessionId !== undefined) return { kind: 'session', host, sessionId }
  const [, appHost, projectId, appId] = APP_RE.exec(address) ?? []
  if (appHost !== undefined && projectId !== undefined && appId !== undefined) return { kind: 'app', host: appHost, projectId, appId }
  return null
}

export function ownSessionId(address: string, host: string): string | null {
  const p = parseAddress(address)
  return p?.kind === 'session' && p.host === host && !p.sessionId.includes('.') ? p.sessionId : null
}

export function inHubTerms(address: string, hub: string, machine?: { host: string; id: string }): string {
  if (address === sessionAddress(hub, PERSON_ID)) return PERSON
  const p = parseAddress(address)
  return machine && p?.kind === 'session' && p.host === machine.host && !p.sessionId.includes('.') ? sessionAddress(hub, `${machine.id}.${p.sessionId}`) : address
}

function checked(address: string): string {
  if (!parseAddress(address)) throw new Error(`Not a mail address: ${JSON.stringify(address)}`)
  return address
}
