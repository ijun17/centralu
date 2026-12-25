import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'

vi.mock('./install.js', () => ({ findOpenCode: () => ({ command: 'opencode', args: [] }) }))
vi.mock('../../os/exec.js', () => ({ execText: async () => ({ stdout: '1.19.4\n', stderr: '' }) }))

const { openCodeProfile } = await import('./index.js')
const { realOs } = await import('../../os/real.js')

let data = ''
beforeEach(() => {
  data = tempRoot('opencode-data-')
  vi.stubEnv('XDG_DATA_HOME', data)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await removeTree(data)
})

describe("OpenCode's line in the tool list (#2572)", () => {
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
    const launch = await openCodeProfile().launch({ sessionId: 's1', cwd: '/work', permissionPreset: 'auto', projectTrusted, noSettingFiles })
    expect(launch?.env).toEqual(env)
  })
})
