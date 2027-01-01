import type { ToolDescriptor } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { raceTimeout, waitForExit } from '../../timing.js'
import { lineSplitter } from '../../transport/json-lines.js'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { frameRecorder, type FrameRecorder } from '../frames/recorder.js'
import { spawnLocalAgent, type LocalSpawnSpec } from '../local-process.js'

export function tapProcess<P extends AgentProcess>(proc: P, recorder: FrameRecorder | undefined): P {
  if (!recorder) return proc
  const out = lineSplitter((line) => line.trim() && recorder.frame('out', line))
  const original: unknown = Reflect.get(proc.stdin, 'write')
  if (typeof original !== 'function') return proc
  Object.defineProperty(proc.stdin, 'write', {
    configurable: true,
    writable: true,
    value: (chunk: unknown, ...rest: unknown[]): unknown => {
      if (typeof chunk === 'string') out.push(chunk)
      else if (chunk instanceof Uint8Array) out.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
      const written: unknown = Reflect.apply(original, proc.stdin, [chunk, ...rest])
      return written
    },
  })
  const incoming = lineSplitter((line) => line.trim() && recorder.frame('in', line))
  proc.stdout.on('data', (chunk: Buffer | string) => incoming.push(chunk))
  const said = lineSplitter((line) => recorder.frame('stderr', line))
  proc.stderr?.on('data', (chunk: Buffer | string) => said.push(chunk))
  proc.once('exit', (code, signal) => recorder.exit(code, signal))
  return proc
}

function tapSessionProcess<P extends AgentProcess>(proc: P, sessionId: string): P {
  return tapProcess(proc, frameRecorder(sessionId))
}

export const howToInstall = ({ label, install }: Pick<ToolDescriptor, 'label' | 'install'>): string => `${label} is not installed. Run in a terminal:\n${install}`

export const toolNotInstalled = (tool: Pick<ToolDescriptor, 'label' | 'install'>): Error => rpcError(howToInstall(tool), 'tool_not_installed')

export function conversationGone(label: string): Error {
  return rpcError(`${label} has no record of this conversation`, 'conversation_gone')
}

const STOP_GRACE_MS = 2_000

export type ToolStart = {
  sessionId?: string
  spawn?: (spec: LocalSpawnSpec) => AgentProcess
}

export function startToolProcess(spec: LocalSpawnSpec, how: ToolStart = {}): AgentProcess {
  const plain: AgentSpawnSpec = { command: spec.command, args: spec.args, env: spec.env, ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }), ...(spec.opensBrowser ? { opensBrowser: true } : {}) }
  const proc = (how.spawn ?? spawnLocalAgent)({ ...plain, ...(spec.signal ? { signal: spec.signal } : {}), endsWithHost: true })
  return how.sessionId ? tapSessionProcess(proc, how.sessionId) : proc
}

export function logToolStderr(proc: AgentProcess, label: string): void {
  proc.stderr?.on('data', (d) => {
    const s = String(d).trim()
    if (s) console.error(`[${label}]`, s.slice(0, 500))
  })
}

export async function endInput(proc: AgentProcess | null, end: () => void, graceMs = STOP_GRACE_MS): Promise<void> {
  if (proc?.noteTree && graceMs > 0) await raceTimeout(proc.noteTree(), graceMs / 4, undefined)
  end()
}

export async function stopToolProcess(proc: AgentProcess, opts: { graceMs?: number; exited?: boolean } = {}): Promise<void> {
  const graceMs = opts.graceMs ?? STOP_GRACE_MS
  const askedAt = performance.now()
  await endInput(proc, () => proc.stdin.end(), opts.exited ? 0 : graceMs)
  const gone = opts.exited === true || (await waitForExit(proc, graceMs - (performance.now() - askedAt)))
  if (!gone) proc.kill('SIGKILL')
}
