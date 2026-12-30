import { afterEach, describe, expect, it, vi } from 'vitest'
import { NO_GIT } from './codex/no-git.test-helpers.js'
import { temporaryFolder } from './frames/replay.test-helpers.js'
import { createAdapters } from './registry.js'

const home = temporaryFolder('cc-no-agent-')
afterEach(() => {
  vi.unstubAllEnvs()
  home.remove()
})

describe('an agent that is not installed (#3397)', () => {
  it('says so by its name with the command that installs it, the same for each', async () => {
    for (const name of ['PATH', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA']) vi.stubEnv(name, home.path)
    for (const adapter of createAdapters({ git: NO_GIT }).values()) {
      const { descriptor } = adapter
      expect(await adapter.detect()).toEqual({
        tool: descriptor.name,
        installed: false,
        loggedIn: false,
        detail: `${descriptor.label} is not installed. Run in a terminal:\n${descriptor.install}`,
        setup: { state: 'not_installed', install: 'terminal', signIn: 'terminal' },
      })
    }
  })
})
