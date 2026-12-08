import type { brokerPtyModule, personOpener, PtyBroker } from './broker-pty.js'
import type { CommandRunner } from './commands.js'
import type { markOwnChildren } from './strays.js'
import type { TerminalService } from './terminal.js'

export type { PtyBroker } from './broker-pty.js'
export type { CommandRunner } from './commands.js'
export type { PtyModule } from './pty-slot.js'
export type { TerminalService } from './terminal.js'

/**
 * The terminal and the Run button, as main.ts takes them: it starts the broker, marks its children and makes the services
 * at their own points in the host's start, so these are the members it calls there
 */
export type HostTerminal = {
  readonly PtyBroker: typeof PtyBroker
  readonly brokerPtyModule: typeof brokerPtyModule
  readonly personOpener: typeof personOpener
  readonly markOwnChildren: typeof markOwnChildren
  readonly TerminalService: typeof TerminalService
  readonly CommandRunner: typeof CommandRunner
}
