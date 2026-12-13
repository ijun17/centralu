import { isObj } from '../kernel/json-value.js'

export type ExecFailure = {
  code?: unknown
  stdout?: string
  stderr?: string
  message?: string
  timedOut?: boolean
  aborted?: unknown
}

export function execFailure(e: unknown): ExecFailure {
  if (!isObj(e)) return {}
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined)
  return { code: e.code, stdout: text(e.stdout), stderr: text(e.stderr), message: text(e.message), timedOut: e.timedOut === true ? true : undefined, aborted: e.aborted }
}
