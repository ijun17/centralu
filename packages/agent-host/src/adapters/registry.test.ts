import { describe, expect, it, vi } from 'vitest'
import { NO_GIT } from './codex/no-git.test-helpers.js'

/*
 * The host's opener (`personOpener`, `main.ts`) reaches Antigravity's sign-in only
 * through the registry. Dropped there, the sign-in opens the browser from the host, inside the job on Windows, and no
 * type says so.
 */
const profiles = vi.hoisted(() => [] as unknown[])
vi.mock('./antigravity/index.js', async (original) => {
  const real = await original<typeof import('./antigravity/index.js')>()
  return {
    ...real,
    antigravityProfile: (deps: Parameters<typeof real.antigravityProfile>[0]) => {
      profiles.push(deps)
      return real.antigravityProfile(deps)
    },
  }
})

const { createAdapters } = await import('./registry.js')

describe("the registry's Antigravity", () => {
  it("hands the host's opener to the sign-in, and none when the host has none", () => {
    const openUrl = (_url: string) => {}
    createAdapters({ openUrl, git: NO_GIT })
    expect(profiles.at(-1)).toEqual({ signIn: { openUrl } })
    createAdapters({ git: NO_GIT })
    expect(profiles.at(-1)).toEqual({})
  })
})

describe('the registry is the only fallback for a tool choice', () => {
  it('a saved tool this build no longer ships falls back to the first registered adapter, and an empty registry has none', async () => {
    const { registeredTool } = await import('./registry.js')
    const adapters = createAdapters({ git: NO_GIT })
    const first = [...adapters.keys()][0]!
    expect(registeredTool(adapters, first)).toBe(first)
    expect(registeredTool(adapters, 'gone-tool')).toBe(first)
    expect(registeredTool(adapters, null)).toBe(first)
    expect(registeredTool(new Map(), first)).toBeNull()
  })
})
