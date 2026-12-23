import type { AppErrorBundle } from '@cc/protocol'

export type HeldErrorBundle = AppErrorBundle

export type NewError = Omit<HeldErrorBundle, 'text' | 'denied'>

type AppErrorKind = AppErrorBundle['kind']

export const ERRORS_KEPT = 10

const KIND_LABEL: Record<AppErrorKind, string> = {
  start: 'the add-on could not start',
  crash: "the add-on's process ended",
  tool: 'a tool call failed',
}

export function errorBundle(app: string, b: NewError): HeldErrorBundle {
  const lines = [`Add-on ${app}: ${KIND_LABEL[b.kind]} (${new Date(b.at).toISOString()})`]
  if (b.tool) lines.push(`Tool: ${b.tool}`)
  if (b.args !== null) lines.push(`Arguments: ${b.args}`)
  if (b.runId) lines.push(`Run id: ${b.runId}`)
  lines.push(`Reason: ${b.message}`)
  lines.push(b.stderr.length ? `stderr (last lines):\n${b.stderr.join('\n')}` : 'stderr: (the add-on printed nothing)')
  return { ...b, denied: null, text: lines.join('\n') }
}
