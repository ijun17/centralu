import { MACHINE_ID_RE } from './machines.js'

export const USER_APP_SCOPE = '_user'

export function appKeyOf(ref: AppIdent): string
export function appKeyOf(projectId: string | null | undefined, appId: string, machine?: string | null): string
export function appKeyOf(a: AppIdent | string | null | undefined, appId?: string, machine?: string | null): string {
  const ref: AppIdent = typeof a === 'object' && a !== null ? a : { projectId: a, appId: appId ?? '', machine }
  return ref.machine && ref.projectId == null
    ? `${ref.machine}:${USER_APP_SCOPE}/${ref.appId}`
    : `${ref.projectId ?? USER_APP_SCOPE}/${ref.appId}`
}

export function parseAppKey(
  key: string,
): { projectId: string | null; appId: string; machine?: string } | null {
  const at = key.indexOf('/')
  if (at <= 0 || at === key.length - 1) return null
  const scope = key.slice(0, at)
  const appId = key.slice(at + 1)
  const colon = scope.indexOf(':')
  if (colon >= 0) {
    const machine = scope.slice(0, colon)
    return scope.slice(colon + 1) === USER_APP_SCOPE && MACHINE_ID_RE.test(machine)
      ? { projectId: null, appId, machine }
      : null
  }
  return { projectId: scope === USER_APP_SCOPE ? null : scope, appId }
}

export type AppIdent = { projectId?: string | null; appId: string; machine?: string | null }

export function sameApp(a: AppIdent, b: AppIdent): boolean {
  if (a.appId !== b.appId || (a.projectId ?? null) !== (b.projectId ?? null)) return false
  return a.projectId != null || (a.machine ?? null) === (b.machine ?? null)
}

export function appLabel(ref: { projectId: string | null; appId: string }): string {
  return `${ref.projectId === null ? 'user' : ref.projectId.slice(0, 8)}/${ref.appId}`
}

export function noSuchAppText(ref: { projectId: string | null; appId: string }): string {
  return `There is no such mini app: ${ref.projectId ?? 'user'}/${ref.appId}`
}
