import type {
  TerminalInfo,
  CommandRunInfo,
} from '@cc/protocol/client'
import type { Unsubscribe } from './common.js'

export interface TerminalPort {
  list(projectId: string): Promise<TerminalInfo[]>
  create(projectId: string, cols: number, rows: number): Promise<TerminalInfo>
  close(terminalId: string): Promise<void>
  input(terminalId: string, data: string): Promise<void>
  resize(terminalId: string, cols: number, rows: number): Promise<void>
  restart(terminalId: string, cols: number, rows: number): Promise<TerminalInfo>
  onOutput(handler: (e: { terminalId: string; data: string }) => void): Unsubscribe
  onExit(handler: (e: { terminalId: string; exitCode: number | null }) => void): Unsubscribe
}

export interface CommandRunPort {
  run(projectId: string, command: string, cols: number, rows: number): Promise<CommandRunInfo>
  stop(projectId: string, command: string): Promise<void>
  state(projectId: string): Promise<CommandRunInfo[]>
  log(projectId: string, command: string): Promise<(CommandRunInfo & { history: string }) | null>
  resize(projectId: string, command: string, cols: number, rows: number): Promise<void>
}
