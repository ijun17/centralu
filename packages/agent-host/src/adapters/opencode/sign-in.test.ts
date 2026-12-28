import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolSetup } from '@cc/protocol'
import { eventually, SLOW } from '../../../../../tooling/test-timing.js'
import { alive, pidIn } from '../../process.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { stopSignIns } from '../../tool-sign-ins.js'
import { killLeftovers, ownPid } from '../fake-agent-cli.test-helpers.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })

const cli = vi.hoisted(() => ({ launch: { command: '', args: [] as string[] } }))
vi.mock('./install.js', () => ({ findOpenCode: () => cli.launch }))

const { openCodeProfile } = await import('./index.js')
const { realOs } = await import('../../os/real.js')
const { files, env } = realOs()

const OFFERED = {
  openai: [
    { type: 'oauth', label: 'ChatGPT Pro/Plus (browser)' },
    { type: 'oauth', label: 'ChatGPT Pro/Plus (headless)' },
    { type: 'api', label: 'Manually enter API Key' },
  ],
  'github-copilot': [{ type: 'oauth', label: 'Login with GitHub Copilot' }],
  xai: [
    { type: 'oauth', label: 'SuperGrok Subscription' },
    { type: 'api', label: 'Manually enter API Key' },
  ],
}

const ANSWERS: Record<string, { url: string; instructions: string }> = {
  openai: { url: 'https://auth.openai.com/codex/device', instructions: 'Enter code: KFOO-XFHE9' },
  'github-copilot': { url: 'https://github.com/login/device', instructions: 'Enter code: 1BCB-B18C' },
  xai: { url: 'https://accounts.x.ai/oauth2/device?user_code=K7XV-H399', instructions: 'Open https://accounts.x.ai/oauth2/device on any device and enter code: K7XV-H399' },
}

const fakeOpenCode = (dir: string, offered: object, answers: object) => `
const fs = require('node:fs')
const at = (name) => ${JSON.stringify(`${dir}/`)} + name
const offered = ${JSON.stringify(offered)}
const answers = ${JSON.stringify(answers)}
const allowed = 'Basic ' + Buffer.from(process.env.OPENCODE_SERVER_USERNAME + ':' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64')
const asked = []
const server = require('node:http').createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const say = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (req.headers.authorization !== allowed || !process.env.OPENCODE_SERVER_PASSWORD) return say(401, {})
  asked.push([req.method, req.url, body ? JSON.parse(body) : null])
  fs.writeFileSync(at('asked'), JSON.stringify(asked))
  if (req.url === '/provider/auth') return say(200, offered)
  const [, , id, , step] = req.url.split('/')
  if (step === 'authorize') return say(200, { ...answers[id], method: 'auto' })
  const wait = setInterval(() => {
    if (!fs.existsSync(at('end'))) return
    const end = fs.readFileSync(at('end'), 'utf8')
    if (!end) return
    clearInterval(wait)
    end === 'approved' ? say(200, true) : say(400, { name: 'ProviderAuthOauthCallbackFailed', data: {} })
  }, 20)
})
process.on('SIGTERM', () => {})
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(at('args'), JSON.stringify(process.argv.slice(1)))
  fs.writeFileSync(at('pid'), String(process.pid))
  console.log('opencode server listening on http://127.0.0.1:' + server.address().port)
})
`

let dir = ''
const pids: number[] = []
beforeEach(() => {
  dir = tempRoot('opencode-sign-in-')
  vi.stubEnv('XDG_DATA_HOME', dir)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  killLeftovers(pids)
  await removeTree(dir)
})

function openCode(offered: object = OFFERED, answers: object = ANSWERS, version: string | Promise<string> = '1.19.6') {
  cli.launch = { command: env.execPath, args: ['-e', fakeOpenCode(dir, offered, answers), '--'] }
  const { setup } = openCodeProfile({ version: async () => version })
  if (!setup) throw new Error('OpenCode has no sign-in')
  const told: ToolSetup[] = []
  const ended = new Promise<ToolSetup>((resolve) =>
    setup.onChange((now) => {
      told.push(now)
      if (now.state !== 'signing_in') resolve(now)
    }),
  )
  return {
    setup,
    told,
    ended,
    async started() {
      const pid = ownPid(await pidIn(`${dir}/pid`))
      pids.push(pid)
      return pid
    },
    end: (how: 'approved' | 'denied') => files.writeFileSync(`${dir}/end`, how),
    read: (name: 'args' | 'asked'): unknown => JSON.parse(files.readFileSync(`${dir}/${name}`, 'utf8')),
  }
}

describe('signing in to a provider of OpenCode over its own server', () => {
  it('starts no server once cancelled, also when the version was still being read', async () => {
    let answer = (_version: string) => {}
    const { setup } = openCode(OFFERED, ANSWERS, new Promise<string>((resolve) => (answer = resolve)))
    setup.signIn('openai')
    const cancelled = setup.cancelSignIn()
    answer('1.19.6')
    expect((await cancelled).failure?.reason).toBe('cancelled')
    expect(files.existsSync(`${dir}/args`)).toBe(false)
  })

  it('starts no server of OpenCode 2, also when a window that offers it asks', async () => {
    const { setup, ended } = openCode(OFFERED, ANSWERS, 'opencode v2.6.7')
    setup.signIn('openai')
    expect((await ended).failure?.message).toContain('does not support OpenCode 2')
    expect(files.existsSync(`${dir}/args`)).toBe(false)
  })

  it.each([
    ['openai', { method: 1 }, { url: 'https://auth.openai.com/codex/device', code: 'KFOO-XFHE9' }],
    ['github-copilot', { method: 0, inputs: { deploymentType: 'github.com' } }, { url: 'https://github.com/login/device', code: '1BCB-B18C' }],
    ['xai', { method: 0 }, { url: 'https://accounts.x.ai/oauth2/device?user_code=K7XV-H399', code: 'K7XV-H399' }],
  ])('%s: shows its page and code, waits for the approval, and leaves no server', async (way, sent, waiting) => {
    const { setup, ended, started, end, read } = openCode()
    setup.signIn(way)
    const pid = await started()
    await eventually(() => setup.current().waiting !== undefined)
    expect(setup.current()).toMatchObject({ state: 'signing_in', signIn: 'none', waiting })
    end('approved')
    expect(await ended).toMatchObject({ state: 'ready', signIn: 'none' })
    expect(setup.current()).not.toHaveProperty('failure')
    expect(alive(pid)).toBe(false)
    expect(read('args')).toEqual(['serve', '--hostname', '127.0.0.1', '--port', '0'])
    expect(read('asked')).toEqual([
      ['GET', '/provider/auth', null],
      ['POST', `/provider/${way}/oauth/authorize`, sent],
      ['POST', `/provider/${way}/oauth/callback`, { method: sent.method }],
    ])
  })

  it.each([
    ['openai', 'ChatGPT Pro/Plus (browser)'],
    ['github-copilot', 'GitHub Copilot (browser)'],
    ['xai', 'SuperGrok Subscription (browser)'],
  ])('%s: starts no way it does not know to give a code, also when a version offers no other', async (way, label) => {
    const { setup, ended, started, read } = openCode({ [way]: [{ type: 'oauth', label }] })
    setup.signIn(way)
    await started()
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'this version of OpenCode does not offer it with a code' })
    expect(read('asked')).toEqual([['GET', '/provider/auth', null]])
  })

  it.each([
    ['a page of another host', { url: 'https://auth.openai.com.example.com/device', instructions: 'Enter code: KFOO-XFHE9' }],
    ['no code', { url: 'https://auth.openai.com/oauth/authorize', instructions: 'Complete authorization in your browser.' }],
  ])('shows nothing for %s', async (_what, answer) => {
    const { setup, told, ended, started } = openCode(OFFERED, { openai: answer })
    setup.signIn('openai')
    await started()
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'OpenCode gave no code to sign in with' })
    expect(told.some((s) => s.waiting)).toBe(false)
  })

  it('a sign-in that is refused says it did not finish, and OpenCode stays usable', async () => {
    const { setup, ended, started, end } = openCode()
    setup.signIn('xai')
    await started()
    end('denied')
    expect(await ended).toMatchObject({ state: 'ready', failure: { reason: 'failed', message: 'OpenCode did not finish the sign-in' } })
  })

  it('leaves no server once the host has stopped its sign-ins', async () => {
    const { setup, started } = openCode()
    setup.signIn('openai')
    const pid = await started()
    expect(alive(pid)).toBe(true)
    await stopSignIns(new Map([['opencode', { setup }]]))
    expect(alive(pid)).toBe(false)
  })
})
