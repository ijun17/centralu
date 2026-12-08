import type { personOpener } from './broker-pty.js'
import type { CommandRunner } from './commands.js'
import type { markOwnChildren } from './strays.js'
import type { TerminalService, TerminalSink } from './terminal.js'

export type { PtyBroker } from './broker-pty.js'
export type { CommandRunner } from './commands.js'
export type { PtyModule } from './pty-slot.js'
export type { TerminalService } from './terminal.js'

/**
 * The terminal and the Run button, as the host takes them at their own points in its start: the broker started before the
 * work job (Windows, #1067), the mark on what this host starts, what the host opens for the person, and the services
 */
export type HostTerminal = {
  /** Starts the broker that keeps terminals outside the host's work job; a failure is logged and terminals start in the host */
  startBroker(log: (line: string) => void): void
  readonly markOwnChildren: typeof markOwnChildren
  /** What the host opens for the person stays outside its work job: the broker opens it, when there is one */
  personOpener(): ReturnType<typeof personOpener>
  /** The terminals and the Run button's commands, their output on one frame lane */
  services(screens: TerminalSink): { terminals: TerminalService; commandRuns: CommandRunner }
}
