import { describe, expect, it, vi } from 'vitest'
import { NO_GIT } from './codex/no-git.test-helpers.js'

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

const codexDeps = vi.hoisted(() => [] as { openUrl?: unknown }[])
vi.mock('./codex/index.js', async (original) => {
  const real = await original<typeof import('./codex/index.js')>()
  return {
    ...real,
    CodexAdapter: class extends real.CodexAdapter {
      constructor(deps: ConstructorParameters<typeof real.CodexAdapter>[0]) {
        super(deps)
        codexDeps.push(deps)
      }
    },
  }
})

const { createAdapters } = await import('./registry.js')

describe('a sign-in in the browser', () => {
  it("of Antigravity and Codex gets the host's opener, and none when the host has none", () => {
    const openUrl = (_url: string) => {}
    createAdapters({ openUrl, git: NO_GIT })
    expect(profiles.at(-1)).toEqual({ signIn: { openUrl } })
    expect(codexDeps.at(-1)?.openUrl).toBe(openUrl)
    createAdapters({ git: NO_GIT })
    expect(profiles.at(-1)).toEqual({})
    expect(codexDeps.at(-1)?.openUrl).toBeUndefined()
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

describe('what a running session was started with', () => {
  it('is told apart by every adapter when the permission, the trust or the folder changed', () => {
    const started = { cwd: '/work', permissionPreset: 'ask', projectTrusted: true } as const
    const changes = [{}, {}, { permissionPreset: 'auto' }, { projectTrusted: false }, { cwd: '/other' }] as const
    const told = [...createAdapters({ git: NO_GIT }).values()].map((a) => [a.tool, new Set(changes.map((c) => a.launchSettingsFingerprint?.({ ...started, ...c }))).size])
    expect(told).toEqual(told.map(([tool]) => [tool, 4]))
  })
})
