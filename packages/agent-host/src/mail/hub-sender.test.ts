import { describe, expect, it } from 'vitest'
import { HUB_SENDER, isHubSender } from './hub-sender.js'

describe("the hub's sender under both names (#2133)", () => {
  it('is recorded under the new name, and either name is read', () => {
    expect(HUB_SENDER).toBe('_hub-assistant')
    expect(isHubSender('_hub-orchestrator')).toBe(true)
    expect(isHubSender('_hub-coordinator')).toBe(false)
    expect(isHubSender(undefined)).toBe(false)
  })
})
