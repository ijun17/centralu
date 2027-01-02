import { randomUUID } from 'node:crypto'
import type { CallToolResult } from '@modelcontextprotocol/client'
import type { MiniappLifecycle } from './miniapp-lifecycle.js'
import type { MiniappEntry, Blocker, OpenRun } from './miniapp-entry.js'
import type { MiniappProcess } from '../process/miniapp-process.js'
import { isTooLarge, toolAnswerTooLarge } from '../process/large-answer.js'
import { chainStart } from './chain-start.js'
import { RUN_META, type CallOrigin } from '../rules/broker-terms.js'
import type { NewError } from './errors.js'
import { NOTICE_META } from './notices.js'
import type { MiniappRef } from '../rules/ref.js'
import { RunRow, type MiniappRunListed, type RunLedger } from '../rules/runs.js'
import type { MiniappCallOutcome, MiniappCaller, MiniappRunStatus, RuntimeTiming } from './runtime-types.js'
import type { Audience } from '../rules/visibility.js'

export type CallsHost = {
  readonly timing: RuntimeTiming
  readonly lifecycle: MiniappLifecycle
  readonly runs: RunLedger | null
  blocker(e: MiniappEntry): Blocker | null
  masker(ref: MiniappRef): (text: string) => string
  recordError(e: MiniappEntry, b: NewError, proc?: MiniappProcess | null): void
  emitChanged(ref: MiniappRef, cause?: MiniappCaller | null): void
  noticeAddress(e: MiniappEntry, sessionId: string): string | null
}

export type MiniappCallOptions = {
  signal?: AbortSignal
  onRun?: (runId: string) => void
  onProgress?: (message: string) => void
  notListed?: true
}

export class MiniappCalls {
  readonly openRuns = new Map<string, OpenRun>()
  constructor(private host: CallsHost) {}

  chainOf(runId: string): { ref: MiniappRef; tool: string }[] {
    const path: { ref: MiniappRef; tool: string }[] = []
    let run = this.openRuns.get(runId)
    for (let hops = 0; run && hops < 32; hops++) {
      path.unshift({ ref: run.entry.ref, tool: run.tool })
      run = run.caller.kind === 'app' ? this.openRuns.get(run.caller.parentRunId) : undefined
    }
    return path
  }

  chainOrigin(runId: string): CallOrigin | null {
    const run = chainStart(this.openRuns, runId)
    if (run?.caller.kind === 'session') return { kind: 'session', sessionId: run.caller.sessionId }
    return run?.caller.kind === 'view' ? { kind: 'view', app: run.entry.ref } : null
  }

  openOf(e: MiniappEntry): MiniappRunListed[] {
    const open = [...this.openRuns.values()].filter((r) => r.entry === e && r.caller.kind !== 'hook')
    return open.map((r) => ({ ...r.row.running(), tokens: null, failure: null }))
  }

  async call(e: MiniappEntry, name: string, args: Record<string, unknown>, caller: MiniappCaller, opts: MiniappCallOptions = {}): Promise<MiniappCallOutcome> {
    const runId = `run_${randomUUID()}`
    opts.onRun?.(runId)
    const t0 = Date.now()
    const redact = this.host.masker(e.ref)
    const row = new RunRow(
      caller.kind === 'hook' ? null : this.host.runs,
      {
        id: runId,
        projectId: e.ref.projectId,
        appId: e.ref.appId,
        kind: 'tool',
        tool: name,
        callerKind: caller.kind === 'hook' ? 'session' : caller.kind,
        callerSessionId: caller.kind === 'session' ? caller.sessionId : null,
        parentRunId: caller.kind === 'app' ? caller.parentRunId : null,
        createdAt: t0,
      },
      args,
      redact,
    )
    if (caller.kind !== 'view') row.open()
    let sent = false
    let readOnly = false
    let callee: MiniappProcess | null = null
    const done = (status: MiniappRunStatus, result: CallToolResult | null, error: string | null): MiniappCallOutcome => {
      if (status === 'error' && sent) {
        this.host.recordError(
          e,
          {
            kind: 'tool',
            at: Date.now(),
            message: redact(error ?? '').split('\n')[0]!,
            stderr: [],
            tool: name,
            args: row.summary(),
            runId,
          },
          callee,
        )
      }
      const durationMs = Date.now() - t0
      row.close(status, error, result)
      if (sent && !readOnly) this.host.emitChanged(e.ref, caller)
      return { runId, status, result, error, durationMs }
    }

    const blocked = this.host.blocker(e)
    if (blocked) return done('rejected', null, (caller.kind === 'view' && blocked.forPerson) || blocked.reason)
    let parent: OpenRun | null = null
    if (caller.kind === 'app') {
      parent = this.openRuns.get(caller.parentRunId) ?? null
      if (!parent) return done('rejected', null, `The run that asked for this call is not open: ${caller.parentRunId}`)
    }
    if (opts.signal?.aborted) return done('cancelled', null, 'Cancelled before the call was sent')

    const abort = new AbortController()
    const open: OpenRun = { entry: e, pipeId: null, row, tool: name, caller, abort }
    this.openRuns.set(runId, open)
    try {
      return await this.host.lifecycle.use(e, async (proc) => {
        const found = e.life.tools?.find((t) => t.tool.name === name)
        if (!found) return done('rejected', null, `This mini app has no tool named ${name}`)
        const need: Audience = caller.kind === 'view' ? 'app' : 'model'
        if (caller.kind !== 'hook' && !found.visibility.includes(need)) {
          return done('rejected', null, `${name} is not open to ${need === 'app' ? 'views' : 'agents'} (visibility: ${JSON.stringify(found.visibility)})`)
        }
        if (opts.notListed) return done('rejected', null, `${name} was not in the caller's tool list when it called, so nothing ran. Call it again.`)

        const upstream = [opts.signal, parent?.abort.signal].filter((x): x is AbortSignal => !!x)
        if (caller.kind === 'app' && !chainStart(this.openRuns, caller.parentRunId)) return done('rejected', null, 'The call that started this chain has ended')
        if (upstream.some((sig) => sig.aborted)) return done('cancelled', null, 'Cancelled while the mini app was starting')
        readOnly = found.tool.annotations?.readOnlyHint === true
        if (!readOnly) row.open()
        const onUp = () => abort.abort(new Error('the caller cancelled this call'))
        for (const sig of upstream) sig.addEventListener('abort', onUp, { once: true })
        open.pipeId = e.life.pipeId
        sent = true
        callee = proc
        const origin = this.chainOrigin(runId)
        const notice = origin?.kind === 'session' ? this.host.noticeAddress(e, origin.sessionId) : null
        try {
          const result = await proc.client.callTool(
            { name, arguments: args, _meta: { [RUN_META]: runId, ...(notice ? { [NOTICE_META]: notice } : {}) } },
            {
              signal: abort.signal,
              timeout: this.host.timing.callTimeoutMs,
              resetTimeoutOnProgress: true,
              onprogress: (p) => {
                if (typeof p.message === 'string' && p.message.trim()) opts.onProgress?.(p.message)
              },
            },
          )
          return result.isError ? done('error', result, resultText(result) || 'The tool returned an error with no text') : done('ok', result, null)
        } catch (err) {
          if (abort.signal.aborted) return done('cancelled', null, 'The caller cancelled this call')
          if (proc.stoppedFor) return done('error', null, `${e.ref.appId} was stopped while this call ran (${proc.stoppedFor}), so it may have done part of it.`)
          return done('error', null, isTooLarge(err) ? toolAnswerTooLarge(name) : (err as Error).message)
        } finally {
          abort.abort()
          for (const sig of upstream) sig.removeEventListener('abort', onUp)
        }
      })
    } catch (err) {
      return done('error', null, (err as Error).message)
    } finally {
      this.openRuns.delete(runId)
    }
  }
}

export function resultText(result: CallToolResult): string {
  return result.content
    .map((c) => (c.type === 'text' ? c.text : `[${c.type}]`))
    .join('\n')
}
