import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventually, SLOW } from '../../../../../tooling/test-timing.js'
import { realOs } from '../../os/real.js'
import { alive } from '../../process.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { stopSignIns } from '../../tool-sign-ins.js'
import { signInCli, signInScript } from '../core/sign-in-cli.test-helpers.js'
import { killLeftovers } from '../fake-agent-cli.test-helpers.js'
import { GrokAdapter, grokProfile } from './index.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })

const MARKER = 'marker-state'
const CODE = 'CQB4-TWME'

const deviceText = (page: string) =>
  `\nTo sign in, open this URL in your browser:\n\n  ${page}?user_code=${CODE}\n\nConfirm this code in your browser:\n\n  ${CODE}\n\n\u001b[90mOnly continue with a code you requested. Don't share it with anyone.\u001b[0m\n\nWaiting for authorization...\n`

const DEVICE = deviceText('https://accounts.x.ai/oauth2/device')
const BROWSER = `\nSigning in with Grok...\n\nOpen this URL to sign in:\n  https://auth.x.ai/oauth2/authorize?state=${MARKER}\n`

let dir = ''
let logged: string[] = []
const pids: number[] = []
beforeEach(() => {
  dir = tempRoot('grok-sign-in-')
  logged = []
  vi.stubEnv('GROK_HOME', dir)
  vi.stubEnv('XAI_API_KEY', '')
  vi.spyOn(console, 'error').mockImplementation((...said: unknown[]) => void logged.push(said.join(' ')))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  killLeftovers(pids)
  await removeTree(dir)
})

async function grok(prints: string) {
  const os = realOs()
  const script = signInScript(dir, {
    answers: "if (args[0] === '--version') { console.log('grok 1.0.116 (d45bc0d81417)'); process.exit(0) }\nfs.writeFileSync(at('auth.json'), '{}')",
    err: prints,
    signedIn: `fs.writeFileSync(at('auth.json'), '{"https://auth.x.ai::client":{"key":"stored"}}')`,
  })
  const launch = { command: os.env.execPath, args: ['-e', script, '--'] }
  const adapter = new GrokAdapter(grokProfile({ os: { ...os, tools: { ...os.tools, find: () => '/usr/local/bin/grok', resolve: () => launch } } }))
  return { adapter, ...(await signInCli(dir, adapter, pids)) }
}

describe('signing in to Grok Build with its own command', () => {
  it('offers the browser and a code, and no API key, which it does not store', async () => {
    const { found } = await grok(BROWSER)
    expect(found).toEqual({
      state: 'signed_out',
      install: 'terminal',
      signIn: 'terminal',
      ways: [
        { id: 'xai', label: 'xAI account', needs: 'browser' },
        { id: 'xai-code', label: 'xAI account with a code', needs: 'code' },
      ],
    })
  })

  it('in the browser: gives the command no input, passes on nothing it prints, and is signed in once it ends', async () => {
    const { adapter, setup, told, ended, started, end, read } = await grok(BROWSER)
    setup.signIn('xai')
    await started()
    await eventually(() => realOs().files.existsSync(`${dir}/stdin`))
    expect(read('args')).toEqual(['login', '--oauth'])
    expect(read('stdin')).toBe('')
    expect(setup.current()).not.toHaveProperty('waiting')
    end(0)
    expect((await ended).failure).toBeUndefined()
    expect(await adapter.detect()).toMatchObject({ setup: { state: 'ready' }, signInStamp: expect.any(String) })
    expect(JSON.stringify([told, logged])).not.toContain(MARKER)
  })

  it('with a code: shows the page and the code the command prints, and is signed in once it ends', async () => {
    const { adapter, setup, ended, started, end, read } = await grok(DEVICE)
    setup.signIn('xai-code')
    await started()
    await eventually(() => setup.current().waiting !== undefined)
    expect(read('args')).toEqual(['login', '--device-auth'])
    expect(setup.current()).toMatchObject({ state: 'signing_in', waiting: { url: `https://accounts.x.ai/oauth2/device?user_code=${CODE}`, code: CODE } })
    end(0)
    await ended
    expect((await adapter.detect()).setup?.state).toBe('ready')
  })

  it('shows no page of another host, only its own printed after it', async () => {
    const { setup, told, ended, started, end } = await grok(deviceText('https://accounts.x.ai.example.com/oauth2/device') + DEVICE)
    setup.signIn('xai-code')
    await started()
    await eventually(() => setup.current().waiting !== undefined)
    end(1)
    await ended
    expect(JSON.stringify(told)).not.toContain('example.com')
  })

  it('stays signed out after one that did not finish, though the command left its empty file', async () => {
    const { adapter, setup, ended, started, end } = await grok(BROWSER)
    setup.signIn('xai')
    await started()
    end(1)
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'Grok Build reported an error' })
    expect(realOs().files.readFileSync(`${dir}/auth.json`, 'utf8')).toBe('{}')
    expect(await adapter.detect()).toMatchObject({ loggedIn: false, setup: { state: 'signed_out', failure: { reason: 'failed' } } })
  })

  it('leaves no process once the host has stopped its sign-ins', async () => {
    const { adapter, setup, started } = await grok(DEVICE)
    setup.signIn('xai-code')
    const pid = await started()
    expect(alive(pid)).toBe(true)
    await stopSignIns(new Map([['grok', adapter]]))
    expect(alive(pid)).toBe(false)
  })
})
