import type { AppErrorBundle } from '@cc/protocol'

export type HeldErrorBundle = AppErrorBundle

type AppErrorKind = AppErrorBundle['kind']

export const ERRORS_KEPT = 10

const KIND_LABEL: Record<AppErrorKind, string> = {
  start: 'the app could not start',
  crash: "the app's process ended",
  tool: 'a tool call failed',
}

export function errorBundle(app: string, input: Omit<HeldErrorBundle, 'text' | 'denied'> & { denied?: HeldErrorBundle['denied'] }): HeldErrorBundle {
  const b = { ...input, denied: input.denied ?? null }
  const lines = [`App ${app}: ${KIND_LABEL[b.kind]} (${new Date(b.at).toISOString()})`]
  if (b.tool) lines.push(`Tool: ${b.tool}`)
  if (b.args !== null) lines.push(`Arguments: ${b.args}`)
  if (b.runId) lines.push(`Run id: ${b.runId}`)
  lines.push(`Reason: ${b.message}`)
  if (b.denied) lines.push(`The person denied this: ${b.denied.name} may not ${b.denied.text}`)
  lines.push(b.stderr.length ? `stderr (last lines):\n${b.stderr.join('\n')}` : 'stderr: (the app printed nothing)')
  return { ...b, text: lines.join('\n') }
}
