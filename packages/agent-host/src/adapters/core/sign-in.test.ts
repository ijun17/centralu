import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupOfDetection, type ToolSetup, type ToolSignInWay } from '@cc/protocol'
import { signInsRunning, stopSignIns } from '../../tool-sign-ins.js'
import { SetupFailure } from './setup-failure.js'
import { httpsPage, ToolSignIn, type SignInHow } from './sign-in.js'

const WAYS: ToolSignInWay[] = [
  { id: 'web', label: 'Account', needs: 'browser' },
  { id: 'device', label: 'Account with a code', needs: 'code' },
  { id: 'key', label: 'API key…', needs: 'key' },
]

let logged: string[] = []
beforeEach(() => {
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...said: unknown[]) => void logged.push(said.join(' ')))
})
afterEach(() => vi.restoreAllMocks())

const started: { way: string; how: SignInHow; end: () => void; fail: (err: Error) => void }[] = []
beforeEach(() => void (started.length = 0))

function signIn(o: { ways?: ToolSignInWay[]; limitMs?: Partial<Record<ToolSignInWay['needs'], number>>; stopMs?: number; heedsAbort?: boolean } = {}) {
  const told: ToolSetup[] = []
  const s = new ToolSignIn({
    label: 'Tool',
    ways: o.ways ?? WAYS,
    ...(o.limitMs ? { limitMs: o.limitMs } : {}),
    ...(o.stopMs === undefined ? {} : { stopMs: o.stopMs }),
    run: (way, how) =>
      new Promise<void>((resolve, reject) => {
        started.push({ way, how, end: resolve, fail: reject })
        if (o.heedsAbort !== false) how.signal.addEventListener('abort', () => reject(new Error('aborted')))
      }),
  })
  s.detected(setupOfDetection(true, false), 'before')
  const next = new Promise<ToolSetup>((resolve) =>
    s.onChange((setup) => {
      told.push(setup)
      if (setup.state !== 'signing_in') resolve(setup)
    }),
  )
  return { s, told, ended: next }
}

describe('a sign-in Centralu runs for a tool', () => {
  it('offers its ways beside the terminal sign-in, shows the code while it waits, and ends in the state the detect finds', async () => {
    const { s, told, ended } = signIn()
    expect(s.current()).toEqual({ state: 'signed_out', install: 'terminal', signIn: 'terminal', ways: WAYS })
    expect(s.signIn('device').state).toBe('signing_in')
    const waiting = { url: 'https://example.com/device', code: 'ABCD-EFGH' }
    started[0]!.how.show(waiting)
    expect(told.at(-1)).toMatchObject({ state: 'signing_in', waiting })
    started[0]!.end()
    expect((await ended).waiting).toBeUndefined()
    expect(s.detected(setupOfDetection(true, true), 'after')).toEqual({ state: 'ready', install: 'terminal', signIn: 'terminal', ways: WAYS })
  })

  it('runs one sign-in at a time, and refuses a way it does not have and a key sent as a way', async () => {
    const { s } = signIn()
    s.signIn('web')
    s.signIn('device')
    expect(started.map((r) => r.way)).toEqual(['web'])
    expect(() => s.signIn('nope')).toThrow('no such way')
    expect(() => s.signIn()).toThrow('no such way')
    expect(() => s.signIn('key')).toThrow('no such way')
    await expect(s.signInWithKey('sk-1')).rejects.toThrow('already being signed in')
    await s.cancelSignIn()
  })

  it('a cancelled sign-in says so, and one that takes too long timed out, even when what runs it does not listen', async () => {
    for (const heedsAbort of [true, false]) {
      const stopped = signIn({ heedsAbort, stopMs: 5 })
      stopped.s.signIn('web')
      expect((await stopped.s.cancelSignIn()).failure).toMatchObject({ reason: 'cancelled' })
      const late = signIn({ heedsAbort, stopMs: 5, limitMs: { browser: 5 } })
      late.s.signIn('web')
      expect((await late.ended).failure).toMatchObject({ reason: 'timed_out' })
    }
  })

  it('the host stops every sign-in that still runs, and one that never ends does not hold it', async () => {
    const held = signIn({ heedsAbort: false, stopMs: 5 })
    held.s.signIn('web')
    await stopSignIns(new Map([['tool', { setup: held.s }], ['other', {}]]))
    expect(started[0]!.how.signal.aborted).toBe(true)
    expect(held.s.current().state).toBe('signed_out')
  })

  it('a failed sign-in keeps its reason until the tool is signed in another way, without an address or an account in it', async () => {
    const { s, ended } = signIn()
    s.signIn('web')
    started[0]!.fail(new Error('no answer from https://auth.example.com/?code=1 for me@example.com'))
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'no answer from (address) for (email)' })
    expect(s.detected(setupOfDetection(true, true), 'before').failure).toBeDefined()
    expect(s.detected(setupOfDetection(true, true), 'after').failure).toBeUndefined()
  })

  it('a reason a runner worded itself is told as it is', async () => {
    const { s, ended } = signIn()
    s.signIn('web')
    started[0]!.fail(new SetupFailure('failed', 'The account has no plan'))
    expect((await ended).failure?.message).toBe('The account has no plan')
  })
})

describe('an API key', () => {
  it('goes to the runner alone: no window sees a sign-in under way, and neither the failure nor the log holds the key', async () => {
    const { s, told } = signIn()
    const saved = s.signInWithKey('sk-marker')
    expect(started[0]!.how.key).toBe('sk-marker')
    expect(s.current().state).toBe('signed_out')
    expect(signInsRunning(new Map([['tool', { setup: s }]]))).toBe(1)
    started[0]!.fail(new Error('refused sk-marker'))
    expect((await saved).failure).toEqual({ reason: 'failed', message: 'refused (key)' })
    expect(signInsRunning(new Map([['tool', { setup: s }]]))).toBe(0)
    expect(JSON.stringify([told, logged])).not.toContain('sk-marker')
    expect(told.map((t) => t.state)).toEqual(['signed_out'])
  })

  it('is refused by a tool that takes none', async () => {
    const { s } = signIn({ ways: [WAYS[0]!] })
    await expect(s.signInWithKey('sk-1')).rejects.toThrow('takes no API key')
    expect(started).toEqual([])
  })
})

describe('a page a tool names', () => {
  it('is opened only over https on a host of that tool', () => {
    const onHost = (host: string) => host === 'auth.example.com'
    expect(httpsPage(' https://auth.example.com/a?b=1 ', onHost)?.href).toBe('https://auth.example.com/a?b=1')
    for (const raw of ['http://auth.example.com/', 'https://example.com/', 'https://a@auth.example.com/', 'https://auth.example.com:8443/', 'javascript:alert(1)', 'nothing', '']) expect(httpsPage(raw, onHost)).toBeNull()
  })
})
