import type { Readable, Writable } from 'node:stream'

export interface AgentProcess {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr?: Readable | null
  readonly pid?: number
  readonly exitCode: number | null
  readonly signalCode?: NodeJS.Signals | null
  readonly killed: boolean
  kill(signal?: NodeJS.Signals): boolean
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  on(event: 'error', listener: (error: Error) => void): this
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  once(event: 'error', listener: (error: Error) => void): this
  off(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  off(event: 'error', listener: (error: Error) => void): this
  stderrTail?(): string
  noteTree?(heldOnly?: boolean): Promise<void>
  commandsLeft?(): boolean
}

export type AgentSpawnSpec = { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined>; endsWithHost?: boolean; opensBrowser?: boolean }
