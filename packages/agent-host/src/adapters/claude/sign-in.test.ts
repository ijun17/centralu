import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolSetup } from '@cc/protocol'
import { eventually, SLOW } from '../../../../../tooling/test-timing.js'
import { alive, pidIn } from '../../process.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { stopSignIns } from '../../tool-sign-ins.js'
import { killLeftovers, ownPid } from '../fake-agent-cli.test-helpers.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })

const cli = vi.hoisted(() => ({ launch: { command: '', args: [] as string[] } }))
vi.mock('../../tool-launch.js', async (original) => ({
  ...(await original<typeof import('../../tool-launch.js')>()),
  toolLaunch: () => cli.launch,
  toolExecutable: () => null,
}))
vi.mock('../../env-path.js', async (original) => ({ ...(await original<typeof import('../../env-path.js')>()), whichTool: () => '/usr/local/bin/claude' }))

const { ClaudeAdapter } = await import('./index.js')
const { realOs } = await import('../../os/real.js')
const { existsSync, readFileSync, writeFileSync } = realOs().files

const MARKER = 'marker-state'

const fakeClaude = (dir: string) => `
const fs = require('node:fs')
const at = (name) => ${JSON.stringify(`${dir}/`)} + name
const args = process.argv.slice(1)
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0) }
if (args[1] === 'status') { const loggedIn = fs.existsSync(at('signed-in')); console.log(JSON.stringify({ loggedIn })); process.exit(loggedIn ? 0 : 1) }
fs.writeFileSync(at('args'), JSON.stringify(args))
let fed = ''
process.stdin.on('data', (d) => (fed += d))
process.stdin.on('end', () => fs.writeFileSync(at('stdin'), JSON.stringify(fed)))
process.stdout.write('Opening browser to sign in…\\nIf the browser didn\\'t open, visit:\\nhttps://claude.ai/oauth/authorize?${MARKER}\\nPaste code here if prompted > ')
process.stderr.write('Couldn\\'t log in: ${MARKER}\\n')
process.on('SIGTERM', () => {})
fs.writeFileSync(at('pid'), String(process.pid))
setInterval(() => {
  if (!fs.existsSync(at('end'))) return
  const code = Number(fs.readFileSync(at('end'), 'utf8') || NaN)
  if (code === 0) fs.writeFileSync(at('signed-in'), '')
  if (!Number.isNaN(code)) process.exit(code)
}, 20)
`

let dir = ''
let logged: string[] = []
const pids: number[] = []
beforeEach(() => {
  dir = tempRoot('claude-sign-in-')
  cli.launch = { command: realOs().env.execPath, args: ['-e', fakeClaude(dir)] }
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...said: unknown[]) => void logged.push(said.join(' ')))
})
afterEach(async () => {
  vi.restoreAllMocks()
  killLeftovers(pids)
  await removeTree(dir)
})

async function claude() {
  const adapter = new ClaudeAdapter({ startGapMs: 0 })
  const told: ToolSetup[] = []
  const found = (await adapter.detect()).setup
  const ended = new Promise<ToolSetup>((resolve) =>
    adapter.setup.onChange((now) => {
      told.push(now)
      if (now.state !== 'signing_in') resolve(now)
    }),
  )
  const started = async () => {
    const pid = ownPid(await pidIn(`${dir}/pid`))
    pids.push(pid)
    return pid
  }
  const end = (code: number) => writeFileSync(`${dir}/end`, String(code))
  return { adapter, found, told, ended, started, end }
}

const read = (name: string): unknown => JSON.parse(readFileSync(`${dir}/${name}`, 'utf8'))

describe("signing in to Claude Code with its own command", () => {
  it('offers every way the command has, each in the browser', async () => {
    const { found } = await claude()
    expect(found).toEqual({
      state: 'signed_out',
      install: 'terminal',
      signIn: 'terminal',
      ways: [
        { id: 'claudeai', label: 'Claude subscription', needs: 'browser' },
        { id: 'console', label: 'Anthropic Console', needs: 'browser' },
        { id: 'sso', label: 'Single sign-on (SSO)', needs: 'browser' },
      ],
    })
  })

  it.each(['claudeai', 'console', 'sso'])('starts it with --%s alone, gives it no input, and passes on nothing it prints', async (way) => {
    const { adapter, told, ended, started, end } = await claude()
    adapter.setup.signIn(way)
    await started()
    await eventually(() => existsSync(`${dir}/stdin`))
    expect(read('args')).toEqual(['auth', 'login', `--${way}`])
    expect(read('stdin')).toBe('')
    expect(adapter.setup.current()).not.toHaveProperty('waiting')
    end(0)
    expect((await ended).failure).toBeUndefined()
    expect((await adapter.detect()).setup?.state).toBe('ready')
    expect(JSON.stringify([told, logged])).not.toContain(MARKER)
  })

  it('reads the account again after it, not the one it remembered as signed out', async () => {
    const { adapter, ended, started, end } = await claude()
    expect((await adapter.account()).loggedIn).toBe(false)
    adapter.setup.signIn('claudeai')
    await started()
    end(0)
    await ended
    expect((await adapter.account()).loggedIn).toBe(true)
  })

  it('says that it failed without repeating what it printed', async () => {
    const { adapter, told, ended, started, end } = await claude()
    adapter.setup.signIn('claudeai')
    await started()
    end(1)
    expect((await ended).failure).toEqual({ reason: 'failed', message: 'Claude Code reported an error' })
    expect(JSON.stringify([told, logged])).not.toContain(MARKER)
  })

  it('leaves no process once the host has stopped its sign-ins', async () => {
    const { adapter, started } = await claude()
    adapter.setup.signIn('claudeai')
    const pid = await started()
    expect(alive(pid)).toBe(true)
    await stopSignIns(new Map([['claude', adapter]]))
    expect(alive(pid)).toBe(false)
    expect(adapter.setup.current()).toMatchObject({ state: 'signed_out', failure: { reason: 'cancelled' } })
  })
})
