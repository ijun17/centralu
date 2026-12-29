import type { z } from 'zod'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { startToolProcess, stopToolProcess, toolNotInstalled } from '../core/tool-process.js'
import { lookupRecording } from '../frames/recorder.js'
import { AcpConnection, METHOD_NOT_FOUND, RpcError } from './connection.js'
import { launchedIn, readNotice, type AcpProfile } from './profile.js'
import { acpFailure } from './failure.js'
import { InitializeResult, INITIALIZE_PARAMS, type SessionUpdate } from './wire.js'

export const LOOKUP_MS = 12_000

const LOOKUP_GRACE_MS = 1_000

export type AcpLookup = {
  readonly init: InitializeResult
  request<S extends z.ZodType>(method: string, params: unknown, schema: S): Promise<z.infer<S>>
  onUpdate(sessionId: string, listener: (update: SessionUpdate) => void): void
}

export type LookupStart = {
  profile: AcpProfile
  spawn: (spec: AgentSpawnSpec) => AgentProcess
  cwd: string
  timeoutMs?: number
}

export async function withAcpLookup<T>(how: LookupStart, fn: (lookup: AcpLookup) => Promise<T>): Promise<T> {
  const { profile, cwd } = how
  const words = { label: profile.descriptor.label, login: profile.descriptor.login }
  const timeoutMs = how.timeoutMs ?? LOOKUP_MS
  const launch = await profile.launch({ cwd, projectTrusted: false })
  if (!launch) throw toolNotInstalled(words.label, profile.descriptor.install)
  let proc: AgentProcess | null = null
  let conn: AcpConnection | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const recordAs = lookupRecording()
    proc = startToolProcess(launchedIn(launch, cwd), { spawn: how.spawn, ...(recordAs ? { sessionId: recordAs } : {}) })
    const listeners = new Map<string, (update: SessionUpdate) => void>()
    const open = new AcpConnection(
      proc,
      {
        onNotification: (method, params) => {
          const read = readNotice(profile.shape, method, params)
          if (read && 'update' in read) listeners.get(read.sessionId)?.(read.update)
        },
        onRequest: async (_id, method) => {
          throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`)
        },
        onExit: () => {},
      },
      words.label,
    )
    conn = open
    const request = async <S extends z.ZodType>(method: string, params: unknown, schema: S): Promise<z.infer<S>> => {
      const read = schema.safeParse(await open.request(method, params, timeoutMs))
      if (!read.success) throw new Error(`${words.label} answered ${method} in a shape Centralu does not read`)
      return read.data
    }
    const work = (async () => {
      const init = await request('initialize', INITIALIZE_PARAMS, InitializeResult)
      return fn({ init, request, onUpdate: (sessionId, listener) => listeners.set(sessionId, listener) })
    })()
    work.catch(() => {})
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${words.label} did not answer within ${timeoutMs / 1000} s`)), timeoutMs)
    })
    return await Promise.race([work, deadline])
  } catch (err) {
    throw acpFailure(err, words)
  } finally {
    clearTimeout(timer)
    conn?.close()
    if (proc) await stopToolProcess(proc, { graceMs: LOOKUP_GRACE_MS, exited: proc.exitCode !== null || proc.signalCode != null })
  }
}
