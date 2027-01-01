import { asObj, str } from '../kernel/json-value.js'

export type Rights =
  | 'everyday'
  | 'asks'
  | {
      readonly asks?: (params: unknown, host: RightsHost | null) => boolean
      readonly when?: string
      readonly window?: { readonly refuses: (params: unknown, host: RightsHost | null) => boolean; readonly when: string }
      readonly own?: { readonly refuses: (params: unknown, session: string, host: RightsHost | null) => boolean; readonly when: string }
    }
  | 'window'
  | 'link'
  | 'bridge'

export type RightsHost = {
  followsHub(machineId: string): boolean
  updateAtRest(): boolean
  changeRefused(caller: string, target: string): boolean
  ordinarySession(sessionId: string): boolean
}

export const createAbove = (params: unknown): boolean => {
  const p = asObj(params)
  return 'fromHub' in p || 'fromSessionId' in asObj(p.handoff)
}

export const settingsAbove = (params: unknown): boolean => {
  const p = asObj(params)
  return 'by' in p || 'bySession' in p
}

const changesNotBelow =
  (fields: readonly string[]) =>
  (params: unknown, session: string, host: RightsHost | null): boolean => {
    const p = asObj(params)
    if (!fields.some((k) => k in p)) return false
    return typeof p.sessionId !== 'string' || !host || host.changeRefused(session, p.sessionId)
  }
export const SETTINGS_NOT_BELOW = {
  refuses: changesNotBelow(['model', 'effort', 'serviceTier', 'verbosity']),
  when: 'it sets the model, effort, service tier or verbosity of its own session or one not below it: only a session above it changes those',
}
export const SWITCH_TOOL_RIGHTS: Rights = {
  window: { refuses: (params, host) => !host?.ordinarySession(str(asObj(params).sessionId)), when: "it names an Assistant's session, or one that is not listed" },
  own: { refuses: changesNotBelow(['tool']), when: 'it switches the tool of its own session or one not below it: only a session above it does' },
}

export const switchedOn = (key: string) => (params: unknown): boolean => asObj(params)[key] !== false

export const notSwitchedOn = (key: string) => (params: unknown): boolean => asObj(params)[key] !== true

const turnsClisOn = switchedOn('updateAgentClis')

export const prefsWiden = (params: unknown): boolean => {
  const patch = asObj(asObj(params).patch)
  if ('agentDepth' in patch || ('updateAgentClis' in patch && turnsClisOn(patch))) return true
  const notify = asObj(patch.notifyPolicy)
  return notify.approval === false || notify.sound === false
}

export const updateAsks = (params: unknown, host: RightsHost | null): boolean => {
  const p = asObj(params)
  if (p.when !== undefined && p.when !== 'idle') return true
  return typeof p.machineId !== 'string' || host === null || !host.followsHub(p.machineId)
}

export const applyAsks = (_params: unknown, host: RightsHost | null): boolean => host === null || !host.updateAtRest()

export type MethodRights = ReadonlyMap<string, Rights>

export function limitedRight(
  table: MethodRights,
  method: string,
  params: unknown,
  host: RightsHost | null = null,
  session?: string,
): 'everyday' | 'asks' | 'window' | 'link' | 'bridge' | 'own' | 'unknown' {
  const rights = table.get(method)
  if (rights === undefined) return 'unknown'
  if (typeof rights !== 'object') return rights
  if (session !== undefined && rights.own?.refuses(params, session, host)) return 'own'
  if (rights.window?.refuses(params, host)) return 'window'
  return rights.asks?.(params, host) ? 'asks' : 'everyday'
}

const windowWhen = (rights: Rights | undefined): string => (typeof rights === 'object' && rights.window ? ` when ${rights.window.when}` : '')

const ownWhen = (rights: Rights | undefined): string => (typeof rights === 'object' && rights.own ? rights.own.when : '')

export function conditionalRight(table: MethodRights, method: string): boolean {
  const rights = table.get(method)
  return typeof rights === 'object' && rights.asks !== undefined
}

export function limitedRefusal(
  table: MethodRights,
  method: string,
  params: unknown,
  host: RightsHost | null = null,
  session?: string,
): { rights: Exclude<ReturnType<typeof limitedRight>, 'everyday'>; message: string } | null {
  const rights = limitedRight(table, method, params, host, session)
  switch (rights) {
    case 'everyday':
      return null
    case 'asks':
      return { rights, message: `${method} cannot be undone or widens what runs without asking, so it needs the person in the Centralu window` }
    case 'window':
      return { rights, message: `${method} is the person's own answer or the window's own state${windowWhen(table.get(method))}, so only the Centralu window can call it` }
    case 'link':
      return { rights, message: `${method} is for a computer linked to this one, not for the limited credential` }
    case 'bridge':
      return { rights, message: `${method} is a session's own tool channel, not for the limited credential` }
    case 'own':
      return { rights, message: `${method} is refused to a session's credential when ${ownWhen(table.get(method))}` }
    case 'unknown':
      return { rights, message: `Unknown method ${method}` }
  }
}
