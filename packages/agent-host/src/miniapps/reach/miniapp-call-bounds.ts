import { HOUR_MS } from '../../kernel/time-constants.js'

export const TOOL_LIST_WAIT_MS = 15_000

export const DETACHED_KEEP_MS = HOUR_MS
export const RUN_STATUS_TOOL = 'run_status'

export const RUN_NEEDS_ID = `${RUN_STATUS_TOOL} needs a run_id`
export const unknownRun = (runId: string) => `Unknown run id: ${runId} — a session can see only the runs it started on this mini app`
