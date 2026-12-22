import { errorMessage } from '@cc/protocol'
import { brokerPtyModule, personOpener, PtyBroker } from './broker-pty.js'
import { CommandRunner } from './commands.js'
import { runPastHost } from './past-host.js'
import { markOwnChildren } from './strays.js'
import { TerminalService } from './terminal.js'
import type { HostTerminal } from './port.js'

export type { CommandRunner, HostTerminal, PtyBroker, PtyModule, TerminalService } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(): HostTerminal {
  let broker: PtyBroker | null = null
  return {
    startBroker(log) {
      try {
        broker = PtyBroker.start()
      } catch (err) {
        log(`${errorMessage(err)}; terminals start in the host`)
      }
    },
    markOwnChildren,
    personOpener: () => personOpener(broker),
    runPastHost: (r) => runPastHost(broker, r),
    services: (screens) => ({ terminals: new TerminalService(screens, broker ? brokerPtyModule(broker) : undefined), commandRuns: new CommandRunner(screens) }),
  }
}
