import { describe, expect, it } from 'vitest'
import { appMessageFrame } from './app-messages.js'

describe("an app view's message as the agent gets it", () => {
  // #2755: an app's manifest names it, and a joiner between two letters would make it pass for another app
  it('names the app with no hidden character in its name, the joiners included', () => {
    const frame = appMessageFrame({ appId: 'bo\u00adard', projectId: null, name: 'Bo\u00adard' }, 'hello')
    expect(frame.split('\n')[0]).toContain('The app "Bo ard" (app-bo ard)')
  })
})
