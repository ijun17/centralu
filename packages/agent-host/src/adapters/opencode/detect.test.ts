import { describe, expect, it, vi } from 'vitest'

vi.mock('./install.js', () => ({ findOpenCode: () => ({ command: 'opencode', args: [] }) }))
vi.mock('../../os/exec.js', () => ({ execText: async () => ({ stdout: '1.19.4\n', stderr: '' }) }))

const { openCodeProfile } = await import('./index.js')

describe("OpenCode's line in the tool list (#2572)", () => {
  it('is ready with no sign-in, and says free models need no sign-in and what a login adds', async () => {
    const r = await openCodeProfile().detect()
    expect(r).toMatchObject({ installed: true, loggedIn: true, setup: { state: 'ready', signIn: 'none' } })
    expect(r.detail).toBe('opencode 1.19.4 · free models need no sign-in; run opencode auth login in a terminal to add providers')
  })
})

// The folder's own config and rules reach only a session that reads a trusted project's files, as Grok's folder trust (#2712)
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
