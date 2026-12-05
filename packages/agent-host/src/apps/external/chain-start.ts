import type { OpenRun } from './app-entry.js'
import type { AppCaller } from './runtime-types.js'

/** The run that started this run's chain: the first up its parents not made by an app; none when a parent already ended */
export function chainStart(openRuns: ReadonlyMap<string, OpenRun>, runId: string): OpenRun | undefined {
  let run = openRuns.get(runId)
  for (let hops = 0; run && run.caller.kind === 'app' && hops < 32; hops++) run = openRuns.get(run.caller.parentRunId)
  return run?.caller.kind === 'app' ? undefined : run
}

/**
 * The session a call no session made itself is made for (owner 12-06), whose preset decides it as at its own `app` call:
 * an inline view's conversation, or the session that started an app's chain. undefined: a session's own call (decided at
 * its `app` tool, `SessionAppsHub.approveCall`) or a screen the person opened, which runs as before; null: a chain whose
 * start is no longer open
 */
export function madeFor(openRuns: ReadonlyMap<string, OpenRun>, caller: AppCaller): string | null | undefined {
  if (caller.kind !== 'app') return caller.kind === 'view' ? caller.sessionId : undefined
  const start = chainStart(openRuns, caller.parentRunId)?.caller
  return !start || start.kind === 'app' ? null : start.sessionId
}
