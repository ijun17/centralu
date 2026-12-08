import { HostSessionManager } from './host-session-manager.js'

/** A host as the tests start it: the sessions module and the modules it builds, over the store and adapters a test gives */
export type TestHost = HostSessionManager

/** The assembly's test builder (tooling/modules.js `testDoor`): every test that starts the whole host starts it here */
export function testHost(...args: ConstructorParameters<typeof HostSessionManager>): TestHost {
  return new HostSessionManager(...args)
}
