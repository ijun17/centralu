import { setupOfDetection, type ToolSetup, type ToolStatus } from '@cc/protocol/client'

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
  | { kind: 'sign_in_failed'; reason: 'timed_out' | 'failed'; message: string }
  | { kind: 'ineligible'; verifyUri: string | null }
  | { kind: 'sign_in_elsewhere' }

export function verifyUriOf(setup: ToolSetup): string | null {
  const uri = setup.failure?.verifyUri
  return uri?.startsWith('https://') ? uri : null
}

export function setupOf(status: ToolStatus, live: ToolSetup | undefined, linked: boolean): ToolSetup {
  return (linked ? undefined : live) ?? status.setup ?? setupOfDetection(status.installed, status.loggedIn)
}

export function setupView(setup: ToolSetup, linked: boolean): SetupView {
  switch (setup.state) {
    case 'ready':
    case 'unknown':
      return { kind: 'ready' }
    case 'not_installed':
      if (setup.install === 'terminal') return { kind: 'terminal_install' }
      if (setup.failure?.reason === 'unsupported_platform') return { kind: 'unsupported', message: setup.failure.message }
      if (setup.failure && setup.failure.reason !== 'cancelled') return { kind: 'install_failed', message: setup.failure.message }
      return { kind: setup.appFound ? 'install_app_found' : 'install' }
    case 'installing':
      return { kind: 'installing', received: setup.progress?.received ?? 0, total: setup.progress?.total ?? null }
    case 'signing_in':
      return linked ? { kind: 'sign_in_elsewhere' } : { kind: 'signing_in' }
    case 'signed_out':
      if (setup.signIn === 'none') return { kind: 'ready' }
      if (setup.signIn === 'terminal') return { kind: 'terminal_login' }
      if (linked) return { kind: 'sign_in_elsewhere' }
      if (setup.failure?.reason === 'ineligible') return { kind: 'ineligible', verifyUri: verifyUriOf(setup) }
      if (setup.failure?.reason === 'timed_out' || setup.failure?.reason === 'failed') {
        return { kind: 'sign_in_failed', reason: setup.failure.reason, message: setup.failure.message }
      }
      return { kind: 'sign_in' }
  }
}

export function withLiveSetups(tools: readonly ToolStatus[], live: Partial<Record<string, ToolSetup>>): ToolStatus[] {
  return tools.map((t) => {
    const s = live[t.name]
    if (!s) return t
    return {
      ...t,
      installed: s.state !== 'not_installed' && s.state !== 'installing',
      loggedIn: s.state === 'ready' || s.state === 'unknown',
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
    return s.state === 'signed_out' || s.state === 'signing_in'
  })
}
