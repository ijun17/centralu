import type { personOpener } from './broker-pty.js'
import type { CommandRunner } from './commands.js'
import type { RunPastHost } from '../os/port.js'
import type { markOwnChildren } from './strays.js'
import type { TerminalService, TerminalSink } from './terminal.js'

export type { PtyBroker } from './broker-pty.js'
export type { CommandRunner } from './commands.js'
export type { PtyModule } from './pty-slot.js'
export type { TerminalService } from './terminal.js'

export type HostTerminal = {
  startBroker(log: (line: string) => void): void
  readonly markOwnChildren: typeof markOwnChildren
  personOpener(): ReturnType<typeof personOpener>
  readonly runPastHost: RunPastHost
  services(screens: TerminalSink): { terminals: TerminalService; commandRuns: CommandRunner }
}
