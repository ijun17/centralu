import { setupOfDetection, toolUsable, type ToolSetup, type ToolSignInWay, type ToolStatus } from '@cc/protocol/client'

export type WayHere = ToolSignInWay & { elsewhere: boolean }

type SignInFailure = { reason: 'timed_out' | 'failed'; message: string }

export type SetupView =
  | { kind: 'ready' }
  | { kind: 'terminal_install' }
  | { kind: 'terminal_login' }
  | { kind: 'install' }
  | { kind: 'install_app_found' }
  | { kind: 'installing'; received: number; total: number | null }
  | { kind: 'install_failed'; message: string }
  | { kind: 'unsupported'; message: string }
  | { kind: 'sign_in' }
  | { kind: 'signing_in' }
  | { kind: 'choose_way'; ways: WayHere[]; failed: SignInFailure | null; optional?: true }
  | { kind: 'enter_code'; url: string | null; code: string }
  | ({ kind: 'sign_in_failed' } & SignInFailure)
  | { kind: 'ineligible'; verifyUri: string | null }
  | { kind: 'sign_in_elsewhere' }

const httpsOnly = (uri: string | undefined): string | null => (uri?.startsWith('https://') ? uri : null)

export const verifyUriOf = (setup: ToolSetup): string | null => httpsOnly(setup.failure?.verifyUri)

export const signInFailureText = (f: SignInFailure): string => (f.reason === 'timed_out' ? 'Sign-in timed out.' : `Sign-in did not finish: ${f.message}`)

function unfinishedSignIn({ failure }: ToolSetup): SignInFailure | null {
  return failure?.reason === 'timed_out' || failure?.reason === 'failed' ? { reason: failure.reason, message: failure.message } : null
}

function waysHere(setup: ToolSetup | undefined, linked: boolean): WayHere[] {
  const ways = (setup?.ways ?? []).map((w) => ({ ...w, elsewhere: linked && w.needs === 'browser' }))
  return ways.some((w) => !w.elsewhere) ? ways : []
}

export function setsUpHere(setup: ToolSetup | undefined, linked: boolean): boolean {
  return setup?.install === 'centralu' || setup?.signIn === 'centralu' || waysHere(setup, linked).length > 0
}

export function offersMore(setup: ToolSetup | undefined, linked: boolean): boolean {
  return setup?.signIn === 'none' && setup.state !== 'not_installed' && waysHere(setup, linked).length > 0
}

export function setupOf(status: ToolStatus, live: ToolSetup | undefined, linked: boolean): ToolSetup {
  return (linked ? undefined : live) ?? status.setup ?? setupOfDetection(status.installed, status.loggedIn)
}

export function setupView(setup: ToolSetup, linked: boolean, more = false): SetupView {
  switch (setup.state) {
    case 'ready':
    case 'unknown':
      return more && offersMore(setup, linked) ? { kind: 'choose_way', ways: waysHere(setup, linked), failed: unfinishedSignIn(setup), optional: true } : { kind: 'ready' }
    case 'not_installed':
      if (setup.install === 'terminal') return { kind: 'terminal_install' }
      if (setup.failure?.reason === 'unsupported_platform') return { kind: 'unsupported', message: setup.failure.message }
      if (setup.failure && setup.failure.reason !== 'cancelled') return { kind: 'install_failed', message: setup.failure.message }
      return { kind: setup.appFound ? 'install_app_found' : 'install' }
    case 'installing':
      return { kind: 'installing', received: setup.progress?.received ?? 0, total: setup.progress?.total ?? null }
    case 'signing_in':
      if (linked && setup.signIn === 'terminal' && waysHere(setup, linked).length === 0) return { kind: 'terminal_login' }
      if (setup.waiting) return { kind: 'enter_code', url: httpsOnly(setup.waiting.url), code: setup.waiting.code }
      return linked && setup.signIn === 'centralu' ? { kind: 'sign_in_elsewhere' } : { kind: 'signing_in' }
    case 'signed_out': {
      const failed = unfinishedSignIn(setup)
      const ways = waysHere(setup, linked)
      if (setup.signIn === 'none') return { kind: 'ready' }
      if (ways.length > 0) return { kind: 'choose_way', ways, failed }
      if (setup.signIn === 'terminal') return { kind: 'terminal_login' }
      if (linked) return { kind: 'sign_in_elsewhere' }
      if (setup.failure?.reason === 'ineligible') return { kind: 'ineligible', verifyUri: verifyUriOf(setup) }
      return failed ? { kind: 'sign_in_failed', ...failed } : { kind: 'sign_in' }
    }
  }
}

export function withLiveSetups(tools: readonly ToolStatus[], live: Partial<Record<string, ToolSetup>>): ToolStatus[] {
  return tools.map((t) => {
    const s = live[t.name]
    if (!s) return t
    return {
      ...t,
      installed: s.state !== 'not_installed' && s.state !== 'installing',
      loggedIn: toolUsable(s),
      setup: s,
    }
  })
}

export function setupStates(live: Partial<Record<string, ToolSetup>>): string {
  return Object.entries(live)
    .map(([tool, s]) => `${tool}:${s?.state}`)
    .join(',')
}

function setupPairs(states: string): [string, string][] {
  return states
    .split(',')
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf(':')
      return [pair.slice(0, at), pair.slice(at + 1)]
    })
}

export function changedSetupTools(before: string, after: string): string[] {
  const was = new Map(setupPairs(before))
  return setupPairs(after)
    .filter(([tool, state]) => was.get(tool) !== state)
    .map(([tool]) => tool)
}

export function signedOutTools(tools: readonly ToolStatus[]): ToolStatus[] {
  return tools.filter((t) => {
    const s = t.setup ?? setupOfDetection(t.installed, t.loggedIn)
    return s.state === 'signed_out' || (s.state === 'signing_in' && !toolUsable(s))
  })
}
