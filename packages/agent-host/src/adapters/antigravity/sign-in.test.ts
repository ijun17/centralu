import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { signInCli, signInScript } from '../core/sign-in-cli.test-helpers.js'
import { killLeftovers } from '../fake-agent-cli.test-helpers.js'
import { AntigravityAdapter, antigravityProfile } from './index.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })

let dir = ''
const pids: number[] = []
beforeEach(() => {
  dir = tempRoot('agy-sign-in-')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  killLeftovers(pids)
  await removeTree(dir)
})

async function agy() {
  const os = realOs()
  const script = signInScript(dir, {
    answers: "if (args[0] === '--version') { console.log('1.6.5'); process.exit(0) }\nif (args[1] === '--status') process.exit(fs.existsSync(at('signed-in')) ? 0 : 1)",
    out: 'Opening your browser to sign in with Google...\n  https://accounts.google.com/o/oauth2/auth?state=marker-state\n',
    signedIn: "fs.writeFileSync(at('signed-in'), '')",
  })
  const launch = { command: os.env.execPath, args: ['-e', script, '--'] }
  const files = { ...os.files, existsSync: () => false }
  const adapter = new AntigravityAdapter(antigravityProfile({ dataDir: dir, os: { ...os, files, tools: { ...os.tools, find: () => '/usr/local/bin/agy', resolve: () => launch } } }))
  return { adapter, ...(await signInCli(dir, adapter, pids)) }
}

describe('signing in to Antigravity with its own command', () => {
  it('runs agy login in the browser, passes on nothing it prints, and is signed in once it ends', async () => {
    const { adapter, setup, found, told, ended, started, end, read } = await agy()
    expect(found).toEqual({ state: 'signed_out', install: 'terminal', signIn: 'terminal', ways: [{ id: 'google', label: 'Google account', needs: 'browser' }] })
    setup.signIn('google')
    await started()
    expect(read('args')).toEqual(['login'])
    end(0)
    expect((await ended).failure).toBeUndefined()
    expect(await adapter.detect()).toMatchObject({ loggedIn: true, setup: { state: 'ready' } })
    expect(JSON.stringify(told)).not.toContain('marker-state')
  })

  it('stays signed out after one that did not finish', async () => {
    const { adapter, setup, ended, started, end } = await agy()
    setup.signIn('google')
    await started()
    end(1)
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'Antigravity reported an error' })
    expect(await adapter.detect()).toMatchObject({ loggedIn: false, setup: { state: 'signed_out' } })
  })
})
