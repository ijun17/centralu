import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { startToolProcess, stopToolProcess } from './tool-process.js'

export type SignInCommand = { command: string; args: string[]; cwd: string; env: Record<string, string | undefined> }

export function runSignInCommand(label: string, command: SignInCommand, signal: AbortSignal, spawn?: (spec: AgentSpawnSpec) => AgentProcess): Promise<void> {
  const proc = startToolProcess({ ...command, opensBrowser: true }, spawn ? { spawn } : {})
  const stop = () => void stopToolProcess(proc, { graceMs: 0 })
  signal.addEventListener('abort', stop, { once: true })
  proc.stdin.on('error', () => {})
  proc.stdin.end()
  proc.stdout.resume()
  proc.stderr?.resume()
  return new Promise<void>((resolve, reject) => {
    proc.on('error', () => reject(new Error(`${label} could not be started`)))
    proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${label} reported an error`))))
  }).finally(() => signal.removeEventListener('abort', stop))
}
