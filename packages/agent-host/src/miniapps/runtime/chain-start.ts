import type { OpenRun } from './miniapp-entry.js'
import type { MiniappCaller } from './runtime-types.js'

export function chainStart(openRuns: ReadonlyMap<string, OpenRun>, runId: string): OpenRun | undefined {
  let run = openRuns.get(runId)
  for (let hops = 0; run && run.caller.kind === 'app' && hops < 32; hops++) run = openRuns.get(run.caller.parentRunId)
  return run?.caller.kind === 'app' ? undefined : run
}

export function madeFor(openRuns: ReadonlyMap<string, OpenRun>, caller: MiniappCaller): string | null | undefined {
  if (caller.kind !== 'app') return caller.kind === 'view' ? caller.sessionId : undefined
  const start = chainStart(openRuns, caller.parentRunId)?.caller
  if (!start || start.kind === 'app') return null
  return start.sessionId
}
