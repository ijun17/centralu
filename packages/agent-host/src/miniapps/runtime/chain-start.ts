import type { OpenRun } from './miniapp-entry.js'

export function chainStart(openRuns: ReadonlyMap<string, OpenRun>, runId: string): OpenRun | undefined {
  let run = openRuns.get(runId)
  for (let hops = 0; run && run.caller.kind === 'app' && hops < 32; hops++) run = openRuns.get(run.caller.parentRunId)
  return run?.caller.kind === 'app' ? undefined : run
}
