import { describe, expect, it } from 'vitest'
import type { ToolSetup, ToolStatus } from '@cc/protocol/client'
import { changedSetupTools, offersMore, setsUpHere, setupOf, setupStates, setupView, signedOutTools, verifyUriOf, withLiveSetups } from './setupLine.js'

const managed = (over: Partial<ToolSetup>): ToolSetup => ({ state: 'ready', install: 'centralu', signIn: 'centralu', ...over })
const status = (name: string, installed: boolean, loggedIn: boolean, setup?: ToolSetup): ToolStatus => ({
  name,
  label: name,
  mark: name.slice(0, 1).toUpperCase(),
  install: 'npm i -g x',
  login: `${name} login`,
  deletesConversation: true,
  installed,
  loggedIn,
  detail: '',
  ...(setup ? { setup } : {}),
})

describe('setupView: what a tool\'s line says', () => {
  it('a tool that is ready, or whose sign-in cannot be told, has no line', () => {
    expect(setupView(managed({ state: 'ready' }), false)).toEqual({ kind: 'ready' })
    expect(setupView({ state: 'unknown', install: 'terminal', signIn: 'none' }, false)).toEqual({ kind: 'ready' })
  })

  it('a tool that signs in nowhere is never asked to', () => {
    expect(setupView({ state: 'signed_out', install: 'terminal', signIn: 'none' }, false)).toEqual({ kind: 'ready' })
  })

  it('Claude, Codex and Grok keep their terminal hints', () => {
    expect(setupView({ state: 'signed_out', install: 'terminal', signIn: 'terminal' }, false).kind).toBe('terminal_login')
    expect(setupView({ state: 'not_installed', install: 'terminal', signIn: 'terminal' }, false).kind).toBe('terminal_install')
  })

  it('not installed offers Install; installing shows progress; a failure shows why with Retry; a cancel is not a failure', () => {
    expect(setupView(managed({ state: 'not_installed' }), false)).toEqual({ kind: 'install' })
    expect(setupView(managed({ state: 'installing', progress: { received: 5, total: 10 } }), false)).toEqual({ kind: 'installing', received: 5, total: 10 })
    expect(setupView(managed({ state: 'installing' }), false)).toEqual({ kind: 'installing', received: 0, total: null })
    expect(setupView(managed({ state: 'not_installed', failure: { reason: 'checksum', message: 'bad file' } }), false)).toEqual({ kind: 'install_failed', message: 'bad file' })
    expect(setupView(managed({ state: 'not_installed', failure: { reason: 'cancelled', message: 'x' } }), false)).toEqual({ kind: 'install' })
  })

  it('not installed with the tool\'s own app on that machine keeps Install and says so, unless the install failed', () => {
    expect(setupView(managed({ state: 'not_installed', appFound: true }), false)).toEqual({ kind: 'install_app_found' })
    expect(setupView(managed({ state: 'not_installed', appFound: true }), true)).toEqual({ kind: 'install_app_found' })
    expect(setupView(managed({ state: 'not_installed', appFound: true, failure: { reason: 'cancelled', message: 'x' } }), false)).toEqual({ kind: 'install_app_found' })
    expect(setupView(managed({ state: 'not_installed', appFound: true, failure: { reason: 'checksum', message: 'bad file' } }), false)).toEqual({ kind: 'install_failed', message: 'bad file' })
  })

  it('a system Google ships no build for has nothing to press', () => {
    expect(setupView(managed({ state: 'not_installed', failure: { reason: 'unsupported_platform', message: 'no build' } }), false)).toEqual({ kind: 'unsupported', message: 'no build' })
  })

  it('signed out offers Sign in; signing in waits; a timeout and a failure offer it again; a cancel does not apologise', () => {
    expect(setupView(managed({ state: 'signed_out' }), false)).toEqual({ kind: 'sign_in' })
    expect(setupView(managed({ state: 'signing_in' }), false)).toEqual({ kind: 'signing_in' })
    expect(setupView(managed({ state: 'signed_out', failure: { reason: 'timed_out', message: 't' } }), false)).toEqual({ kind: 'sign_in_failed', reason: 'timed_out', message: 't' })
    expect(setupView(managed({ state: 'signed_out', failure: { reason: 'failed', message: 'f' } }), false)).toEqual({ kind: 'sign_in_failed', reason: 'failed', message: 'f' })
    expect(setupView(managed({ state: 'signed_out', failure: { reason: 'cancelled', message: 'c' } }), false)).toEqual({ kind: 'sign_in' })
  })

  it('a linked machine only says where to sign in: no button', () => {
    expect(setupView(managed({ state: 'signed_out' }), true)).toEqual({ kind: 'sign_in_elsewhere' })
    expect(setupView(managed({ state: 'signed_out', failure: { reason: 'timed_out', message: 't' } }), true)).toEqual({ kind: 'sign_in_elsewhere' })
  })

  it('a sign-in running on a linked machine is its own: no Cancel here, the same sentence as when signed out', () => {
    expect(setupView(managed({ state: 'signing_in' }), true)).toEqual({ kind: 'sign_in_elsewhere' })
  })

  it('an account that is not eligible carries Google\'s verification address, and only an https one', () => {
    const ineligible = (verifyUri?: string) => managed({ state: 'signed_out', failure: { reason: 'ineligible', message: 'no', ...(verifyUri ? { verifyUri } : {}) } })
    expect(setupView(ineligible('https://accounts.google.com/verify'), false)).toEqual({ kind: 'ineligible', verifyUri: 'https://accounts.google.com/verify' })
    expect(setupView(ineligible(), false)).toEqual({ kind: 'ineligible', verifyUri: null })
    expect(verifyUriOf(ineligible('http://evil.example'))).toBeNull()
    expect(verifyUriOf(ineligible('javascript:alert(1)'))).toBeNull()
  })
})

describe('setupView: a tool with ways to sign in from Centralu (#3104)', () => {
  const web = { id: 'web', label: 'Account', needs: 'browser' as const }
  const device = { id: 'device', label: 'Account with a code', needs: 'code' as const }
  const own = (over: Partial<ToolSetup>): ToolSetup => ({ state: 'signed_out', install: 'terminal', signIn: 'terminal', ways: [web, device], ...over })

  it('signed out offers its ways; a failure keeps them, a cancel is not a failure', () => {
    const ways = [{ ...web, elsewhere: false }, { ...device, elsewhere: false }]
    expect(setupView(own({}), false)).toEqual({ kind: 'choose_way', ways, failed: null })
    expect(setupView(own({ failure: { reason: 'failed', message: 'no' } }), false)).toEqual({ kind: 'choose_way', ways, failed: { reason: 'failed', message: 'no' } })
    expect(setupView(own({ failure: { reason: 'cancelled', message: 'c' } }), false)).toMatchObject({ failed: null })
  })

  it('on a linked machine a browser way is only for that machine, and a tool with nothing else keeps its terminal hint', () => {
    expect(setupView(own({}), true)).toMatchObject({ ways: [{ id: 'web', elsewhere: true }, { id: 'device', elsewhere: false }] })
    expect(setupView(own({ ways: [web] }), true)).toEqual({ kind: 'terminal_login' })
    expect(setsUpHere(own({ ways: [web] }), true)).toBe(false)
    expect(setsUpHere(own({ ways: [web] }), false)).toBe(true)
  })

  it('a sign-in under way shows its code with an https page only, here and on a linked machine', () => {
    const waiting = (url: string) => own({ state: 'signing_in', waiting: { url, code: 'ABCD' } })
    for (const linked of [false, true]) {
      expect(setupView(own({ state: 'signing_in' }), linked)).toEqual({ kind: 'signing_in' })
      expect(setupView(waiting('https://example.com/device'), linked)).toEqual({ kind: 'enter_code', url: 'https://example.com/device', code: 'ABCD' })
      expect(setupView(waiting('javascript:alert(1)'), linked)).toEqual({ kind: 'enter_code', url: null, code: 'ABCD' })
    }
  })
})

describe('a linked tool that can only be signed in to on its own computer (#3104)', () => {
  it('keeps the terminal hint there, also while someone signs in on it', () => {
    const claude: ToolSetup = { state: 'signing_in', install: 'terminal', signIn: 'terminal', ways: [{ id: 'claudeai', label: 'Claude subscription', needs: 'browser' }] }
    expect(setupView(claude, true)).toEqual({ kind: 'terminal_login' })
    expect(setupView(claude, false)).toEqual({ kind: 'signing_in' })
  })
})

describe('a tool that works without a sign-in, and has ways to add one (#3104)', () => {
  const device = { id: 'openai', label: 'ChatGPT', needs: 'code' as const }
  const free = (over: Partial<ToolSetup>): ToolSetup => ({ state: 'ready', install: 'terminal', signIn: 'none', ways: [device], ...over })

  it('has a line only where more is asked for, and it says a failure there', () => {
    const ways = [{ ...device, elsewhere: false }]
    expect(setupView(free({}), false)).toEqual({ kind: 'ready' })
    expect(setupView(free({}), false, true)).toEqual({ kind: 'choose_way', ways, failed: null, optional: true })
    expect(setupView(free({ failure: { reason: 'failed', message: 'no' } }), false, true)).toMatchObject({ failed: { reason: 'failed', message: 'no' } })
    expect(setupView(managed({ ways: [device] }), false, true)).toEqual({ kind: 'ready' })
    expect(offersMore(free({ state: 'not_installed' }), false)).toBe(false)
    expect(offersMore(free({ ways: undefined }), false)).toBe(false)
  })

  it('stays usable while one runs: signed in as before, and no signed-out donut', () => {
    const running = free({ state: 'signing_in' })
    const [tool] = withLiveSetups([status('opencode', true, true, free({}))], { opencode: running })
    expect(tool).toMatchObject({ installed: true, loggedIn: true })
    expect(signedOutTools([status('opencode', true, true, running)])).toEqual([])
  })
})

describe('setupOf: which setup counts', () => {
  const s = status('antigravity', true, false, managed({ state: 'signed_out' }))
  it('this computer\'s live setup wins over the detection', () => {
    expect(setupOf(s, managed({ state: 'ready' }), false).state).toBe('ready')
  })
  it('a linked machine ignores this computer\'s live setup', () => {
    expect(setupOf(s, managed({ state: 'ready' }), true).state).toBe('signed_out')
  })
  it('a host that predates the setup is read from the two booleans', () => {
    expect(setupOf(status('claude', true, false), undefined, false).state).toBe('signed_out')
    expect(setupOf(status('claude', false, false), undefined, false).state).toBe('not_installed')
  })
})

describe('withLiveSetups: a setup that moved after the list was read', () => {
  it('a sign-in that succeeded makes the tool usable without asking again', () => {
    const list = [status('antigravity', true, false, managed({ state: 'signed_out' })), status('claude', true, true)]
    const out = withLiveSetups(list, { antigravity: managed({ state: 'ready' }) })
    expect(out[0]).toMatchObject({ installed: true, loggedIn: true })
    expect(out[1]).toBe(list[1])
  })
  it('an install that runs is not installed yet', () => {
    const out = withLiveSetups([status('antigravity', false, false)], { antigravity: managed({ state: 'installing' }) })
    expect(out[0]).toMatchObject({ installed: false, loggedIn: false })
  })
})

describe('signedOutTools: which tools get an signed-out donut', () => {
  it('every tool that is installed but signed out, and not one that is missing, ready, or cannot tell', () => {
    const list = [
      status('claude', true, false),
      status('codex', true, true),
      status('grok', false, false),
      status('antigravity', true, false, managed({ state: 'signed_out' })),
      status('opencode', true, true, { state: 'ready', install: 'terminal', signIn: 'none' }),
      status('other', true, true, { state: 'unknown', install: 'terminal', signIn: 'none' }),
    ]
    expect(signedOutTools(list).map((t) => t.name)).toEqual(['claude', 'antigravity'])
  })
  it('a sign-in that runs keeps its donut', () => {
    expect(signedOutTools([status('antigravity', true, false, managed({ state: 'signing_in' }))]).map((t) => t.name)).toEqual(['antigravity'])
  })
})

describe('setupStates: what a list of tools depends on', () => {
  it('an install progress does not change it; a new state does', () => {
    const a = { antigravity: managed({ state: 'installing', progress: { received: 1, total: 10 } }) }
    const b = { antigravity: managed({ state: 'installing', progress: { received: 2, total: 10 } }) }
    expect(setupStates(a)).toBe(setupStates(b))
    expect(setupStates(a)).not.toBe(setupStates({ antigravity: managed({ state: 'signed_out' }) }))
  })
})

describe('changedSetupTools (#2904)', () => {
  it('names the tools whose setup state changed or appeared, not the ones that stayed', () => {
    expect(changedSetupTools('claude:ready,antigravity:signed_out', 'claude:ready,antigravity:ready,codex:installing')).toEqual(['antigravity', 'codex'])
    expect(changedSetupTools('', '')).toEqual([])
  })
})
