import { beforeEach, describe, expect, it, vi } from 'vitest'

const found = vi.hoisted(() => ({ launch: null as { command: string; args: string[] } | null }))
vi.mock('./install.js', () => ({ findOpenCode: () => found.launch }))
vi.mock('../../os/exec.js', () => ({ execText: async () => ({ stdout: '1.19.4\n', stderr: '' }) }))

const { openCodeProfile } = await import('./index.js')

describe("OpenCode's line in the tool list (#2572)", () => {
  beforeEach(() => {
    found.launch = null
  })

  it('is ready with no sign-in, and says free models work and what a login adds', async () => {
    found.launch = { command: 'opencode', args: [] }
    const r = await openCodeProfile().detect()
    expect(r).toMatchObject({ installed: true, loggedIn: true, setup: { state: 'ready', signIn: 'none' } })
    expect(r.detail).toBe('opencode 1.19.4 · free models work; opencode auth login adds providers')
  })

  it('says it is not installed when no opencode is found', async () => {
    const r = await openCodeProfile().detect()
    expect(r).toMatchObject({ installed: false, loggedIn: false, setup: { state: 'not_installed' } })
    expect(r.detail).toBe('OpenCode not found (npm i -g opencode-ai)')
  })
})
