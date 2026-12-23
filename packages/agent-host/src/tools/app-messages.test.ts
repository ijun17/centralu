import { describe, expect, it } from 'vitest'
import { appMessageFrame } from './app-messages.js'

describe("an app view's message as the agent gets it", () => {
  it('names the app with no hidden character in its name, the joiners included', () => {
    const frame = appMessageFrame({ appId: 'bo\u00adard', projectId: null, name: 'Bo\u00adard' }, 'hello')
    expect(frame.split('\n')[0]).toContain('The mini app "Bo ard" (app-bo ard)')
  })
})
