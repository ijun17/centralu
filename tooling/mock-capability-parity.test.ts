import { describe, expect, it } from 'vitest'
import { ToolsMock } from '../packages/platform/src/mock/tools.js'
import { createAdapters } from '../packages/agent-host/src/adapters/registry.js'

const FIELDS = ['verbosities', 'exclusiveWriter', 'toolDeferral', 'instructionChannel', 'processModel', 'builtInSubagents', 'peerMessaging'] as const

describe('the mock tools say what the real adapters say', () => {
  const mock = new ToolsMock(() => {})
  for (const [tool, adapter] of createAdapters()) {
    it(`${tool}: the capabilities its mock profile declares`, async () => {
      const said = (await mock.agents.capabilities({ tool })) as Record<string, unknown>
      const real = adapter.capabilities as Record<string, unknown>
      for (const f of FIELDS) expect([tool, f, said[f] ?? null]).toEqual([tool, f, real[f] ?? null])
    })
  }
})
