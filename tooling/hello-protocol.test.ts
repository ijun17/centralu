import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION } from '../packages/protocol/src/envelope.js'

describe('a hello from plain JavaScript', () => {
  it.each(['../packages/agent-host/src/adapters/codex/centralu-bridge.mjs', '../packages/agent-host/scripts/host-client.mjs', '../scripts/keeper-test-processes.mjs'])('%s says the protocol the host speaks', (file) => {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    expect(/const HOST_PROTOCOL = (\d+)/.exec(text)?.[1]).toBe(String(PROTOCOL_VERSION))
  })
})
