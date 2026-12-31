import { describe, expect, it } from 'vitest'
import { ToolsMock } from '../packages/platform/src/mock/tools.js'
import { createAdapters } from '../packages/agent-host/src/adapters/registry.js'

describe('the mock tools say what the real adapters say', () => {
  const mock = new ToolsMock(() => {})
  for (const [tool, adapter] of createAdapters()) {
    it(`${tool}: the capabilities its mock profile declares`, async () => {
      expect(await mock.agents.capabilities({ tool })).toEqual(adapter.capabilities)
    })
  }
})
