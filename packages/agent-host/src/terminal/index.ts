import { errorMessage } from '@cc/protocol'
import { brokerPtyModule, personOpener, PtyBroker } from './broker-pty.js'
import { CommandRunner } from './commands.js'
import { markOwnChildren } from './strays.js'
import { TerminalService } from './terminal.js'
import type { HostTerminal } from './port.js'

export type { CommandRunner, HostTerminal, PtyBroker, PtyModule, TerminalService } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The terminal and the Run button, built once for the host (docs/architecture.md §2); the broker starts only when asked */
export function wire(): HostTerminal {
  let broker: PtyBroker | null = null
  return {
    startBroker(log) {
      try {
        broker = PtyBroker.start()
      } catch (err) {
        // Terminals then start in the host, inside the job: they work, but what is started there ends with the host
        log(`${errorMessage(err)}; terminals start in the host`)
      }
    },
    markOwnChildren,
    personOpener: () => personOpener(broker),
    services: (screens) => ({ terminals: new TerminalService(screens, broker ? brokerPtyModule(broker) : undefined), commandRuns: new CommandRunner(screens) }),
  }
}
