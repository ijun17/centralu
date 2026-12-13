import type { z } from 'zod'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { startToolProcess, stopToolProcess, toolNotInstalled } from '../core/tool-process.js'
import { lookupRecording } from '../frames/recorder.js'
import { AcpConnection, METHOD_NOT_FOUND, RpcError } from './connection.js'
import { launchedIn, newLookupId, type AcpProfile } from './profile.js'
import { acpFailure, acpSignedOut } from './session.js'
import { InitializeResult, INITIALIZE_PARAMS, readUpdate, type SessionUpdate } from './wire.js'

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
  id?: string
  timeoutMs?: number
}

export async function withAcpLookup<T>(how: LookupStart, fn: (lookup: AcpLookup) => Promise<T>): Promise<T> {
  const { profile, cwd } = how
  const words = { label: profile.descriptor.label, login: profile.descriptor.login, ...(profile.shape ? { shape: profile.shape } : {}) }
  const timeoutMs = how.timeoutMs ?? LOOKUP_MS
  const launch = await profile.launch({ sessionId: how.id ?? newLookupId(), cwd, permissionPreset: 'ask', projectTrusted: false })
  if (!launch) throw toolNotInstalled(words.label, profile.descriptor.install)
  let proc: AgentProcess | null = null
  let conn: AcpConnection | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const recordAs = lookupRecording()
    const stderrLine = profile.shape?.stderrLine?.bind(profile.shape)
    proc = startToolProcess(
      launchedIn(launch, cwd),
      { spawn: how.spawn, ...(recordAs ? { sessionId: recordAs } : {}), ...(stderrLine ? { stderrLine: (l: string) => stderrLine(l) } : {}) },
    )
    const listeners = new Map<string, (update: SessionUpdate) => void>()
    const open = new AcpConnection(
      proc,
      {
        onNotification: (method, params) => {
          const read = method === 'session/update' ? readUpdate(params) : null
          if (read && 'update' in read) listeners.get(read.sessionId)?.(read.update)
        },
        onRequest: async (_id, method) => {
          throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`)
        },
        onExit: () => {},
      },
      words.label,
      stderrLine,
    )
    conn = open
    launch.signInWanted?.watch(() => open.failPending(acpSignedOut(words)))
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
    try {
      conn?.close()
      if (proc) await stopToolProcess(proc, { graceMs: LOOKUP_GRACE_MS, exited: proc.exitCode !== null || proc.signalCode != null })
    } finally {
      await launch.signInWanted?.remove()
    }
  }
}
