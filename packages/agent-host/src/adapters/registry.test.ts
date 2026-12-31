import { describe, expect, it, vi } from 'vitest'

const codexDeps = vi.hoisted(() => [] as { openUrl?: unknown }[])
vi.mock('./codex/index.js', async (original) => {
  const real = await original<typeof import('./codex/index.js')>()
  return {
    ...real,
    CodexAdapter: class extends real.CodexAdapter {
      constructor(deps: ConstructorParameters<typeof real.CodexAdapter>[0]) {
        super(deps)
        codexDeps.push(deps ?? {})
      }
    },
  }
})

const { createAdapters } = await import('./registry.js')

describe('a sign-in in the browser', () => {
  it("of Codex gets the host's opener, and none when the host has none", () => {
    const openUrl = (_url: string) => {}
    createAdapters({ openUrl })
    expect(codexDeps.at(-1)?.openUrl).toBe(openUrl)
    createAdapters()
    expect(codexDeps.at(-1)?.openUrl).toBeUndefined()
  })
})

describe('what a running session was started with', () => {
  it('is told apart by every adapter when the trust or the folder changed', () => {
    const started = { cwd: '/work', projectTrusted: true } as const
    const changes = [{}, {}, { projectTrusted: false }, { cwd: '/other' }] as const
    const told = [...createAdapters().values()].map((a) => [a.tool, new Set(changes.map((c) => a.launchSettingsFingerprint?.({ ...started, ...c }))).size])
    expect(told).toEqual(told.map(([tool]) => [tool, 3]))
  })
})
