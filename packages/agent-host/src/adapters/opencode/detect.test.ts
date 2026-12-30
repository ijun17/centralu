import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeAdapter, managerWorld } from '../../sessions/manager.test-helpers.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

vi.mock('./install.js', () => ({ findOpenCode: () => ({ command: 'opencode', args: [] }) }))
const cli = vi.hoisted(() => ({ version: '', ran: [] as string[] }))
vi.mock('../../os/exec.js', () => ({
  execText: async (_command: string, args: string[]) => {
    cli.ran.push(args.join(' '))
    return { stdout: args[0] === '--version' ? `${cli.version}\n` : '', stderr: '' }
  },
}))

const { openCodeProfile } = await import('./index.js')
const { realOs } = await import('../../os/real.js')

let data = ''
beforeEach(() => {
  Object.assign(cli, { version: '1.19.4', ran: [] })
  data = tempRoot('opencode-data-')
  vi.stubEnv('XDG_DATA_HOME', data)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await removeTree(data)
})

describe("OpenCode's line in the tool list (#2572)", () => {
  it('tells one sign-in from the next by the time of its auth file (#3484)', async () => {
    expect(await openCodeProfile().detect()).not.toHaveProperty('signInStamp')
    const { files, paths } = realOs()
    const file = paths.path.join(data, 'opencode', 'auth.json')
    files.mkdirSync(paths.path.dirname(file), { recursive: true })
    files.writeFileSync(file, '{}')
    expect((await openCodeProfile().detect()).signInStamp).toBe(String(files.statSync(file).mtimeMs))
  })

  it('is ready with no sign-in, offers its own with a code, and says how to add another provider', async () => {
    const r = await openCodeProfile().detect()
    expect(r).toMatchObject({ installed: true, loggedIn: true, setup: { state: 'ready', signIn: 'none', ways: [{ id: 'openai', label: 'ChatGPT', needs: 'code' }, { id: 'github-copilot', label: 'GitHub Copilot', needs: 'code' }, { id: 'xai', label: 'SuperGrok', needs: 'code' }] } })
    expect(r.detail).toBe('opencode 1.19.4 · run opencode auth login in a terminal to add other providers')
  })

  it('says which of them it is signed in to; an API key is not a sign-in', async () => {
    const { files } = realOs()
    files.mkdirSync(`${data}/opencode`)
    files.writeFileSync(`${data}/opencode/auth.json`, JSON.stringify({ openai: { type: 'oauth' }, 'github-copilot': { type: 'oauth' }, xai: { type: 'api', key: 'k' } }))
    expect((await openCodeProfile().detect()).detail).toBe('opencode 1.19.4 · signed in to ChatGPT, GitHub Copilot · run opencode auth login in a terminal to add other providers')
  })
})

describe('what OpenCode is started with', () => {
  it.each([
    [true, false, {}],
    [true, true, { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }],
    [false, true, { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }],
  ] as const)('a project trusted %s, reading no setting files %s, gets %o', async (projectTrusted, noSettingFiles, env) => {
    const launch = await openCodeProfile().launch({ cwd: '/work', projectTrusted, noSettingFiles })
    expect(launch?.env).toEqual(env)
  })
})

describe('OpenCode 2, which has another agent protocol (#3397)', () => {
  const NOT_YET = 'Centralu does not support OpenCode 2 yet. It needs version 1 (npm package opencode-ai).'

  it.each(['opencode v2.6.7', '2.0.0'])('%s: the setup line and the refused start say so, and reading the usage starts nothing of it', async (version) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    cli.version = version
    const profile = openCodeProfile()
    expect(await profile.detect()).toEqual({ tool: 'opencode', installed: false, loggedIn: false, detail: NOT_YET, setup: { state: 'not_installed', install: 'terminal', signIn: 'none' } })
    await expect(profile.launch({ cwd: '/work' })).rejects.toThrow(NOT_YET)
    expect(await profile.localUsage!()).toEqual({})
    expect(new Set(cli.ran)).toEqual(new Set(['--version']))
  })

  it('version 1, installed after the refusal, is taken at the next check and the next start', async () => {
    cli.version = '2.0.0'
    const profile = openCodeProfile()
    expect((await profile.detect()).installed).toBe(false)
    cli.version = '1.20.0'
    expect((await profile.detect()).installed).toBe(true)
    cli.version = '2.0.0'
    const other = openCodeProfile()
    await expect(other.launch({ cwd: '/work' })).rejects.toThrow(NOT_YET)
    cli.version = '1.20.0'
    expect(await other.launch({ cwd: '/work' })).not.toBeNull()
  })

  it('a session is not switched to it, and keeps its conversation', async () => {
    cli.version = 'opencode v2.6.7'
    const { adapters, mgr } = managerWorld()
    adapters.set('opencode', Object.assign(new FakeAdapter(), { tool: 'opencode', detect: () => openCodeProfile().detect() }))
    const { id } = await mgr.starts.createSession({ projectId: null, cwd: data, tool: 'claude' })
    await expect(mgr.processes.switchTool(id, 'opencode')).rejects.toThrow(NOT_YET)
    expect(mgr.table.sessionOf(id)).toMatchObject({ tool: 'claude', externalId: 'ext-1' })
  })

  it.each(['1.20.0', '12.0.0'])('%s is not taken for version 2', async (version) => {
    cli.version = version
    const profile = openCodeProfile()
    expect(await profile.launch({ cwd: '/work' })).not.toBeNull()
    await profile.localUsage!()
    expect(cli.ran).toEqual(['--version', 'stats'])
  })
})
