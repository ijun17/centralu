export const RESERVED_NAME_PREFIX = 'centralu'

export const APP_SERVER_PREFIX = 'app-'

export const appServerName = (appId: string): string => `${APP_SERVER_PREFIX}${appId}`

export const RESERVED_APP_IDS: readonly string[] = ['control']

export const APP_ID_MAX_LENGTH = 32

const NAME_SHAPE = /^[a-z0-9][a-z0-9-]{0,31}$/

export type ServerNameProblem = 'reserved' | 'shape'

export function serverNameProblem(name: string): ServerNameProblem | null {
  if (name.trim().toLowerCase().startsWith(RESERVED_NAME_PREFIX)) return 'reserved'
  if (!NAME_SHAPE.test(name)) return 'shape'
  return null
}

export type NewAppIdProblem = ServerNameProblem | 'server-prefix' | 'builtin'

export function newAppIdProblem(
  id: string,
  reservedIds: readonly string[] = RESERVED_APP_IDS,
): NewAppIdProblem | null {
  const base = serverNameProblem(id)
  if (base) return base
  if (id.startsWith(APP_SERVER_PREFIX)) return 'server-prefix'
  if (reservedIds.includes(id)) return 'builtin'
  return null
}

export function appIdProblemText(id: string, problem: NewAppIdProblem): string {
  if (problem === 'builtin') return `"${id}" is reserved. Pick another mini app id.`
  const why: Record<Exclude<NewAppIdProblem, 'builtin'>, string> = {
    shape: `a mini app id is lowercase letters, digits and hyphens (up to ${APP_ID_MAX_LENGTH}), starting with a letter or digit, with no underscores ("__" separates names in a session's tool names)`,
    reserved: `ids starting with "${RESERVED_NAME_PREFIX}" belong to Centralu itself`,
    'server-prefix': `ids starting with "${APP_SERVER_PREFIX}" are how mini apps attach to sessions`,
  }
  return `"${id}" cannot be a mini app id: ${why[problem]}. Pick another.`
}
