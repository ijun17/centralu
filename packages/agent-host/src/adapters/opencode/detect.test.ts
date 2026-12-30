import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eventually, SLOW } from '../../../../../tooling/test-timing.js'
import { alive } from '../../process.test-helpers.js'
import { FakeAdapter, managerWorld } from '../../sessions/manager.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { killLeftovers } from '../fake-agent-cli.test-helpers.js'
import { fakeOpenCode, type FakeOpenCode } from './fake-opencode.test-helpers.js'

vi.setConfig({ testTimeout: 30_000 * SLOW })

const cli = vi.hoisted(() => ({ launch: { command: '', args: [] as string[] } }))
vi.mock('../../env-path.js', async (original) => ({ ...(await original<object>()), whichTool: () => 'opencode' }))
vi.mock('../../tool-launch.js', async (original) => ({ ...(await original<object>()), launchFor: () => cli.launch }))

const { OpenCodeAdapter, openCodeProfile } = await import('./index.js')

const COPILOT = { id: 'cred_1', integrationID: 'github-copilot', value: { type: 'oauth', access: 'secret-value' } }
const XAI_KEY = { id: 'cred_2', integrationID: 'xai', value: { type: 'key', key: 'secret-value' } }
const LEAVE_1 = 'Centralu needs OpenCode 2.6.7 or newer. This is 1.19.6. Run in a terminal:\nnpm uninstall -g opencode-ai\nnpm i -g @opencode/cli\nYour conversations come along. What you do in OpenCode 2 does not come back to version 1.'
const UPGRADE = 'Centralu needs OpenCode 2.6.7 or newer. This is 2.6.6. Run in a terminal:\nopencode upgrade'

let dir = ''
let fake: FakeOpenCode
beforeEach(() => {
  dir = tempRoot('opencode-detect-')
  fake = fakeOpenCode(dir)
  fake.say('version', '2.7.0')
  cli.launch = fake.launch
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  killLeftovers(fake.servers())
  await removeTree(dir)
})

const starts = () => fake.ran().filter((args) => args.startsWith('serve')).length

describe("OpenCode's line in the tool list (#2572)", () => {
  it('is ready with no sign-in, offers its own with a code, and says how to add another provider', async () => {
    const line = await openCodeProfile().detect()
    expect(line).toMatchObject({ installed: true, loggedIn: true, setup: { state: 'ready', signIn: 'none', ways: [{ id: 'openai', label: 'ChatGPT', needs: 'code' }, { id: 'github-copilot', label: 'GitHub Copilot', needs: 'code' }, { id: 'xai', label: 'SuperGrok', needs: 'code' }] } })
    expect(line.detail).toBe('opencode 2.7.0 · run opencode auth login in a terminal to add other providers')
    expect(line).not.toHaveProperty('signInStamp')
  })

  it('says which of them it is signed in to, tells one sign-in from the next (#3484), and passes on none of their values', async () => {
    fake.say('credentials', JSON.stringify([COPILOT, XAI_KEY]))
    const line = await openCodeProfile().detect()
    expect(line).toMatchObject({ detail: 'opencode 2.7.0 · signed in to GitHub Copilot · run opencode auth login in a terminal to add other providers', signInStamp: 'cred_1 cred_2' })
    expect(JSON.stringify(line)).not.toContain('secret-value')
  })

  it('is there without its sign-ins when its server does not start', async () => {
    fake.say('broken', '')
    const profile = openCodeProfile()
    expect(await profile.detect()).toMatchObject({ installed: true, detail: 'opencode 2.7.0 · run opencode auth login in a terminal to add other providers' })
    await expect(profile.launch({ cwd: '/work' })).rejects.toThrow('OpenCode reported an error')
  })
})

describe('the conversations of version 1, which OpenCode brings over at its first start (#3397)', () => {
  it('hold back a session, not the list, and the server ends with them', async () => {
    fake.say('import', 'running')
    const profile = openCodeProfile()
    expect((await profile.detect()).installed).toBe(true)
    let opened = false
    const launch = profile.launch({ cwd: '/work' }).then((l) => ((opened = true), l))
    expect((await profile.detect()).installed).toBe(true)
    expect({ opened, running: fake.servers().map(alive) }).toEqual({ opened: false, running: [true] })
    fake.say('import', 'completed')
    expect(await launch).not.toBeNull()
    expect({ running: fake.servers().map(alive), starts: starts() }).toEqual({ running: [false], starts: 1 })
  })

  it('that another start waits for are read as ended by the next one', async () => {
    fake.say('import', 'required')
    const profile = openCodeProfile()
    const first = profile.launch({ cwd: '/work' })
    await eventually(() => starts() === 1)
    fake.say('import', 'completed')
    expect(await first).not.toBeNull()
  })

  it('end a waiting start with the error when the server dies, and the next start begins again', async () => {
    fake.say('import', 'dies')
    const profile = openCodeProfile()
    expect((await profile.detect()).installed).toBe(true)
    await expect(profile.launch({ cwd: '/work' })).rejects.toThrow(/^OpenCode (?:reported an error|did not answer)$/)
    fake.say('import', 'completed')
    expect(await profile.launch({ cwd: '/work' })).not.toBeNull()
    expect(starts()).toBe(2)
  })

  it('hold nothing back in a version that no longer knows where to ask for them', async () => {
    fake.say('import', 'running')
    fake.say('gone', '/api/experimental/migration/v1 /api/credential')
    const profile = openCodeProfile()
    expect(await profile.detect()).toMatchObject({ installed: true })
    expect(await profile.launch({ cwd: '/work' })).not.toBeNull()
  })

  it('are there before one is deleted, so that a deleted one does not come back', async () => {
    fake.say('import', 'running')
    const deleted = new OpenCodeAdapter().deleteExternalConversation('ses_1').catch(() => 'answered')
    await eventually(() => starts() === 1)
    expect(fake.ran().filter((args) => args.startsWith('session'))).toEqual([])
    fake.say('import', 'completed')
    expect(await deleted).toBe('answered')
    expect(fake.ran().at(-1)).toBe('session delete --standalone ses_1')
  })
})

describe('what OpenCode is started with', () => {
  it.each([
    [true, false, {}],
    [true, true, { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }],
    [false, true, { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }],
  ] as const)('a project trusted %s, reading no setting files %s, gets %o', async (projectTrusted, noSettingFiles, own) => {
    const launch = await openCodeProfile().launch({ cwd: '/work', projectTrusted, noSettingFiles })
    const { OPENCODE_CONFIG_CONTENT: _config, OPENCODE_LOG_LEVEL: _level, ...env } = launch!.env!
    expect(env).toEqual(own)
  })
})

describe('an OpenCode that Centralu cannot use (#3397)', () => {
  it.each([
    ['1.19.6', LEAVE_1],
    ['2.6.6', UPGRADE],
  ])('%s: the setup line and the refused start say what to do, and nothing of it is started', async (version, words) => {
    fake.say('version', version)
    const profile = openCodeProfile()
    expect(await profile.detect()).toEqual({ tool: 'opencode', installed: false, loggedIn: false, detail: words, setup: { state: 'not_installed', install: 'terminal', signIn: 'terminal' } })
    await expect(profile.launch({ cwd: '/work' })).rejects.toThrow(words)
    expect(await profile.localUsage!()).toEqual({})
    expect(new Set(fake.ran())).toEqual(new Set(['--version']))
  })

  it('is taken at the next check once it is replaced', async () => {
    fake.say('version', '1.19.6')
    const profile = openCodeProfile()
    expect((await profile.detect()).installed).toBe(false)
    fake.say('version', '2.7.0')
    expect((await profile.detect()).installed).toBe(true)
  })

  it('a session is not switched to it, and keeps its conversation', async () => {
    fake.say('version', '1.19.6')
    const { adapters, mgr } = managerWorld()
    adapters.set('opencode', Object.assign(new FakeAdapter(), { tool: 'opencode', detect: () => openCodeProfile().detect() }))
    const { id } = await mgr.starts.createSession({ projectId: null, cwd: dir, tool: 'claude' })
    await expect(mgr.processes.switchTool(id, 'opencode')).rejects.toThrow(LEAVE_1)
    expect(mgr.table.sessionOf(id)).toMatchObject({ tool: 'claude', externalId: 'ext-1' })
  })
})
