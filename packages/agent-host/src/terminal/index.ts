import { brokerPtyModule, personOpener, PtyBroker } from './broker-pty.js'
import { CommandRunner } from './commands.js'
import { markOwnChildren } from './strays.js'
import { TerminalService } from './terminal.js'
import type { HostTerminal } from './port.js'

export type { CommandRunner, HostTerminal, PtyBroker, PtyModule, TerminalService } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The terminal's members (docs/architecture.md §2); it builds and starts nothing */
export function wire(): HostTerminal {
  return { PtyBroker, brokerPtyModule, personOpener, markOwnChildren, TerminalService, CommandRunner }
}
