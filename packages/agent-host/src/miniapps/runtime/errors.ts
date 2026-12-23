import type { AppErrorBundle } from '@cc/protocol'

export type HeldErrorBundle = AppErrorBundle

export type NewError = Omit<HeldErrorBundle, 'text' | 'denied'>

type MiniappErrorKind = AppErrorBundle['kind']

export const ERRORS_KEPT = 10

const KIND_LABEL: Record<MiniappErrorKind, string> = {
  start: 'the mini app could not start',
  crash: "the mini app's process ended",
  tool: 'a tool call failed',
}

export function errorBundle(app: string, b: NewError): HeldErrorBundle {
  const lines = [`Mini app ${app}: ${KIND_LABEL[b.kind]} (${new Date(b.at).toISOString()})`]
  if (b.tool) lines.push(`Tool: ${b.tool}`)
  if (b.args !== null) lines.push(`Arguments: ${b.args}`)
  if (b.runId) lines.push(`Run id: ${b.runId}`)
  lines.push(`Reason: ${b.message}`)
  lines.push(b.stderr.length ? `stderr (last lines):\n${b.stderr.join('\n')}` : 'stderr: (the mini app printed nothing)')
  return { ...b, denied: null, text: lines.join('\n') }
}
