import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { startToolProcess, stopToolProcess, toolNotInstalled } from '../core/tool-process.js'
import { lookupRecording } from '../frames/recorder.js'
import { AcpConnection, METHOD_NOT_FOUND, RpcError } from './connection.js'
import type { AcpProfile } from './profile.js'
import { acpFailure, acpSignedOut } from './session.js'
import { InitializeResult, INITIALIZE_PARAMS, readUpdate, type SessionUpdate } from './wire.js'

/** The whole of a lookup, start to answer: under the host's own 15 s on a tool query (`tool-queries.ts`), so the reason heard is this one */
export const LOOKUP_MS = 12_000

/** A lookup's process holds no turn to tidy up after: it has this long after stdin's end before its tree is killed */
const LOOKUP_GRACE_MS = 1_000

/** One short-lived process of an ACP tool, initialized, for what a lookup asks of it */
export type AcpLookup = {
  readonly init: InitializeResult
  /** The answer, read with `schema`: one of another shape fails the lookup in plain words */
  request<S extends z.ZodType>(method: string, params: unknown, schema: S): Promise<z.infer<S>>
  /** Every `session/update` the agent sends for `sessionId` from now on */
  onUpdate(sessionId: string, listener: (update: SessionUpdate) => void): void
}

export type LookupStart = {
  profile: AcpProfile
  spawn: (spec: AgentSpawnSpec) => AgentProcess
  /** The project the lookup is about: the process runs in it, as a session's does */
  cwd: string
  timeoutMs?: number
}

/**
 * A lookup outside any session (#2479: the past conversations of a folder, one conversation's history, a fork): a process
 * started as a session's is (the profile's launch, under a lookup id of its own, so a per-session folder the launch makes is
 * the lookup's alone), `initialize`, then `fn`. The process is ended however the lookup ends (answered, refused, timed out,
 * or failed to start), and the whole is bounded by `timeoutMs`.
 */
export async function withAcpLookup<T>(how: LookupStart, fn: (lookup: AcpLookup) => Promise<T>): Promise<T> {
  const { profile, cwd } = how
  const words = { label: profile.descriptor.label, login: profile.descriptor.login, ...(profile.shape ? { shape: profile.shape } : {}) }
  const timeoutMs = how.timeoutMs ?? LOOKUP_MS
  const launch = await profile.launch({ sessionId: `lookup-${randomUUID()}`, cwd, permissionPreset: 'safe', projectTrusted: false })
  if (!launch) throw toolNotInstalled(words.label, profile.descriptor.install)
  let proc: AgentProcess | null = null
  let conn: AcpConnection | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const recordAs = lookupRecording()
    const stderrLine = profile.shape?.stderrLine?.bind(profile.shape)
    proc = startToolProcess(
      { command: launch.command, args: launch.args, cwd, env: { ...process.env, ...launch.env } },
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
        // A lookup runs no turn, so the agent has nothing to ask of it
        onRequest: async (_id, method) => {
          throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`)
        },
        onExit: () => {},
      },
      words.label,
      stderrLine,
    )
    conn = open
    // A sign-in the agent starts would wait for a browser nobody opens: the lookup fails as not signed in at once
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
    // Past the deadline its rejection (the process ended under it) has no one to hear it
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
