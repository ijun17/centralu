/* What a test outside terminal builds or reads of it without main.ts: the values its front door gives the host through `wire()` */

export { brokerPtyModule, PtyBroker } from './broker-pty.js'
export { CommandRunner } from './commands.js'
export { spawnPty } from './pty-slot.js'
export { OWNER_MARK, ownerMarkFor } from './strays.js'
export { TerminalService } from './terminal.js'
