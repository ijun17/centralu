import { lineSplitter } from '../../kernel/stream-text.js'
import { startToolProcess, stopToolProcess } from './tool-process.js'

export type SignInCommand = { command: string; args: string[]; cwd: string; env: Record<string, string | undefined> }

export function runSignInCommand(label: string, command: SignInCommand, signal: AbortSignal, heard?: (line: string) => void): Promise<void> {
  const proc = startToolProcess({ ...command, opensBrowser: true })
  const stop = () => void stopToolProcess(proc, { graceMs: 0 })
  signal.addEventListener('abort', stop, { once: true })
  proc.stdin.on('error', () => {})
  proc.stdin.end()
  for (const said of [proc.stdout, proc.stderr]) {
    const lines = heard && lineSplitter(heard)
    said?.on('data', (chunk: Buffer | string) => lines?.push(chunk))
  }
  return new Promise<void>((resolve, reject) => {
    proc.on('error', () => reject(new Error(`${label} could not be started`)))
    proc.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${label} reported an error`))))
  }).finally(() => signal.removeEventListener('abort', stop))
}
