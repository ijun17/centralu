import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolSetup } from '@cc/protocol'
import { eventually, SLOW } from '../../../../../tooling/test-timing.js'
import { realOs } from '../../os/real.js'
import { alive, pidIn } from '../../process.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { stopSignIns } from '../../tool-sign-ins.js'
import { killLeftovers, ownPid } from '../fake-agent-cli.test-helpers.js'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { spawnLocalAgent } from '../local-process.js'
import { CodexAdapter } from './index.js'
import { NO_GIT } from './no-git.test-helpers.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })

const { env } = realOs()

type Fake = { answer?: unknown; error?: unknown; completes?: unknown; exits?: boolean; staysOpen?: boolean; answersNothing?: boolean; answersOnceClosed?: boolean }

const PAGE = 'https://auth.openai.com/oauth/authorize?state=marker-state'
const DEVICE = { type: 'chatgptDeviceCode', loginId: 'l1', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-EFGHI' }

const fakeCodex = (o: Fake, pidFile: string) => `
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
const o = ${JSON.stringify(o)}
const say = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
const completed = (params) => say({ method: 'account/login/completed', params })
const onLine = (line) => {
  const m = JSON.parse(line)
  if (o.answersNothing) return
  if (m.finish) return completed(m.finish)
  if (m.leave) return process.exit(1)
  if (m.method === 'initialize') return say({ id: m.id, result: { userAgent: 'fake' } })
  if (m.method !== 'account/login/start') return
  process.stderr.write('stderr ' + JSON.stringify(m.params) + ' ' + JSON.stringify(o.answer) + '\\n')
  process.stdout.write('stdout ' + JSON.stringify(m.params) + ' ' + JSON.stringify(o.answer) + '\\n')
  if (o.exits) return process.exit(1)
  if (o.answersOnceClosed) {
    process.stdin.on('end', () => say({ id: m.id, result: o.answer }))
    return require('node:fs').writeFileSync(${JSON.stringify(`${pidFile}-asked`)}, '1')
  }
  say(o.error ? { id: m.id, error: o.error } : { id: m.id, result: o.answer })
  if (o.completes) completed(o.completes)
}
let rest = ''
process.stdin.on('data', (d) => {
  const lines = (rest + d).split('\\n')
  rest = lines.pop()
  lines.forEach(onLine)
})
process.stdin.on('end', () => { if (!o.staysOpen) process.exit(0) })
if (o.staysOpen) process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
`

let dir = ''
let logged: string[] = []
const pids: number[] = []
beforeEach(() => {
  dir = tempRoot('codex-sign-in-')
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...said: unknown[]) => void logged.push(said.join(' ')))
})
afterEach(async () => {
  vi.restoreAllMocks()
  killLeftovers(pids)
  await removeTree(dir)
})

function codex(fake: Fake) {
  const pidFile = `${dir}/pid`
  const opened: string[] = []
  const told: ToolSetup[] = []
  const specs: AgentSpawnSpec[] = []
  const procs: AgentProcess[] = []
  const adapter = new CodexAdapter({
    git: NO_GIT,
    openUrl: (url) => void opened.push(url),
    spawn: (spec) => {
      specs.push(spec)
      const proc = spawnLocalAgent({ ...spec, command: env.execPath, args: ['-e', fakeCodex(fake, pidFile)] })
      procs.push(proc)
      return proc
    },
  })
  const { setup } = adapter
  const ended = new Promise<ToolSetup>((resolve) =>
    setup.onChange((now) => {
      told.push(now)
      if (now.state !== 'signing_in') resolve(now)
    }),
  )
  const started = async () => {
    const pid = ownPid(await pidIn(pidFile))
    pids.push(pid)
    return pid
  }
  const send = (line: unknown) => procs[0]!.stdin.write(`${JSON.stringify(line)}\n`)
  const finish = (params: unknown) => send({ finish: params })
  const leave = () => send({ leave: true })
  return { adapter, setup, opened, told, specs, ended, started, finish, leave }
}

describe("a Codex sign-in's process", () => {
  it.each([
    ['waits for the person', { answer: DEVICE, staysOpen: true }],
    ['answers nothing', { answersNothing: true, staysOpen: true }],
  ] satisfies [string, Fake][])('is gone once the host has stopped its sign-ins, though it ends by itself neither when asked nor when its input closes: it %s', async (_what, fake) => {
    const { adapter, setup, started } = codex(fake)
    setup.signIn('chatgpt-code')
    const pid = await started()
    if (!('answersNothing' in fake)) await eventually(() => setup.current().waiting !== undefined)
    expect(alive(pid)).toBe(true)
    await stopSignIns(new Map([['codex', adapter]]))
    expect(alive(pid)).toBe(false)
    expect(setup.current()).toMatchObject({ state: 'signed_out', failure: { reason: 'cancelled' } })
  })

  it('is gone once the sign-in is done', async () => {
    const { setup, started, ended, finish } = codex({ answer: DEVICE, staysOpen: true })
    setup.signIn('chatgpt-code')
    const pid = await started()
    await eventually(() => setup.current().waiting !== undefined)
    finish({ loginId: 'l1', success: true, error: null })
    expect((await ended).failure).toBeUndefined()
    expect(alive(pid)).toBe(false)
  })
})

describe('signing in to Codex with ChatGPT', () => {
  it("opens Codex's own page on this computer and tells its address to no window and no log", async () => {
    const { setup, opened, told, ended, finish } = codex({ answer: { type: 'chatgpt', loginId: 'l1', authUrl: PAGE } })
    setup.signIn('chatgpt')
    await eventually(() => opened.length > 0)
    expect(opened).toEqual([PAGE])
    expect(setup.current().state).toBe('signing_in')
    finish({ loginId: 'l1', success: true, error: null })
    expect((await ended).failure).toBeUndefined()
    expect(JSON.stringify([told, logged])).not.toContain('marker-state')
  })

  it('opens no page once it was stopped, though Codex still answers', async () => {
    const { setup, opened, started } = codex({ answer: { type: 'chatgpt', loginId: 'l1', authUrl: PAGE }, answersOnceClosed: true, staysOpen: true })
    setup.signIn('chatgpt')
    await started()
    await eventually(() => realOs().files.existsSync(`${dir}/pid-asked`))
    expect((await setup.cancelSignIn()).failure?.reason).toBe('cancelled')
    expect(opened).toEqual([])
  })

  it('shows the page and the code, and opens nothing by itself', async () => {
    const { setup, opened, told, ended, finish } = codex({ answer: DEVICE })
    setup.signIn('chatgpt-code')
    await eventually(() => setup.current().waiting !== undefined)
    expect(told.at(-1)?.waiting).toEqual({ url: DEVICE.verificationUrl, code: DEVICE.userCode })
    finish({ loginId: 'l1', success: true, error: null })
    expect((await ended).waiting).toBeUndefined()
    expect(opened).toEqual([])
    expect(logged.join('\n')).not.toContain(DEVICE.userCode)
  })

  it.each([
    ['chatgpt', { type: 'chatgpt', loginId: 'l1', authUrl: 'https://auth.openai.com.example.com/x' }],
    ['chatgpt', { type: 'chatgpt', loginId: 'l1' }],
    ['chatgpt-code', { ...DEVICE, verificationUrl: 'http://auth.openai.com/codex/device' }],
  ])('neither opens nor shows a page that is not on its own sign-in host: %s %j', async (way, answer) => {
    const { setup, opened, told, ended } = codex({ answer })
    setup.signIn(way)
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'Codex gave no page to sign in on' })
    expect(opened).toEqual([])
    expect(told.some((t) => t.waiting)).toBe(false)
  })

  it('does not wait on for the person once Codex has ended by itself', async () => {
    const { setup, ended, leave } = codex({ answer: DEVICE })
    setup.signIn('chatgpt-code')
    await eventually(() => setup.current().waiting !== undefined)
    leave()
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'Codex exited before it was done' })
  })

  it('tells why Codex refused, and that Codex ended by itself', async () => {
    const refused = codex({ answer: DEVICE, completes: { loginId: 'l1', success: false, error: 'The code expired' } })
    refused.setup.signIn('chatgpt-code')
    expect((await refused.ended).failure).toEqual({ reason: 'failed', message: 'The code expired' })
    const wordless = codex({ answer: DEVICE, completes: { loginId: 'l1', success: false, error: null } })
    wordless.setup.signIn('chatgpt-code')
    expect((await wordless.ended).failure).toEqual({ reason: 'failed', message: 'Codex did not finish the sign-in' })
    const gone = codex({ exits: true })
    gone.setup.signIn('chatgpt')
    expect((await gone.ended).failure).toMatchObject({ reason: 'failed', message: expect.stringContaining('exited') as string })
  })
})

describe('an API key for Codex', () => {
  const KEY = 'sk-marker-key'

  it('reaches Codex on its input alone, whatever Codex prints', async () => {
    const { setup, specs, told } = codex({ answer: { type: 'apiKey' }, completes: { loginId: null, success: true, error: null } })
    expect((await setup.signInWithKey(KEY)).failure).toBeUndefined()
    expect(specs).toHaveLength(1)
    expect(JSON.stringify([specs, told, logged])).not.toContain(KEY)
  })

  it('is not in the reason Codex refuses it with', async () => {
    const { setup, told } = codex({ error: { code: -32600, message: `bad key ${KEY}` } })
    expect((await setup.signInWithKey(KEY)).failure).toEqual({ reason: 'failed', message: 'bad key (key)' })
    expect(JSON.stringify([told, logged])).not.toContain(KEY)
  })
})
