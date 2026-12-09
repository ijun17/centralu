import type { Readable, Writable } from 'node:stream'

/**
 * A tool's process as an adapter drives it — what a local `ChildProcess` is. It is also the shape the
 * Agent SDK's `spawnClaudeCodeProcess` returns.
 */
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
  /**
   * The end of what the process wrote to stderr, for a failure message (`withStderrTail`). The SDK keeps it only for
   * a process it spawned itself; this host's own child (`local-process.ts`) keeps it here.
   */
  stderrTail?(): string
  /**
   * Remembers the process groups its tree has now (macOS and Linux), so what it started in a group of its own is ended
   * with it even after it has gone: once a CLI has died, its helpers are under init and no longer found under it. An
   * adapter calls it when the tool runs a command (#1562: a CLI's shell may outlive the CLI). It reads `ps` without
   * holding up the host, and drops a group once no one is left in it, so a sweep hours later reaches no reused number
   */
  noteTree?(): Promise<void>
}

/**
 * `endsWithHost`: the process must end when this host does, even killed outright, whatever it does with stdin's end
 * (#1562, seen on macOS: a CLI with Centralu's bridge attached may outlive a SIGKILLed host).
 */
export type AgentSpawnSpec = { command: string; args: string[]; cwd?: string; env: Record<string, string | undefined>; endsWithHost?: boolean }
