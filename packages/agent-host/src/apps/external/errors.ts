import type { AppErrorBundle } from '@cc/protocol'

/**
 * An app's error bundle (M4 C-6): the moment an app failed to start, crashed, or a tool failed, as one unit. The host only
 * collects it and answers when asked (`apps.errors`, the Assistant's `list_app_errors`). It holds what happened (kind, reason), when, which tool with what arguments (a summary, secrets masked as the run
 * ledger masks them) and the last lines the app printed to stderr then: in spike S-6 what cost an agent fixing an app the most
 * time was "the server is still up but there is no reason anywhere", and stderr is the bundle's body.
 */

/**
 * The bundle as the host holds it: the protocol's `AppErrorBundle`, never copied by hand (a copy drifted, #428). What its
 * fields hold:
 * - `message`: a one-line reason: why it failed to start, the shape it ended in, or the failure a tool returned.
 * - `stderr`: the last lines of the app's stderr, secrets masked.
 * - `tool`, `args`: the failed tool and a summary of that call's arguments, secrets masked by name (tool errors only).
 * - `denied`: the failure came from a person's decision (D-4): the person denied this call's request (or one further up its
 *   chain), so it is not a bug in the app: the screen states the decision (to reverse it: the app's record panel, Permissions →
 *   Forget). Tool failures only.
 * - `text`: the whole bundle as lines of text.
 */
export type HeldErrorBundle = AppErrorBundle

type AppErrorKind = AppErrorBundle['kind']

/** How many bundles are kept per app — the most recent only. Cleared when the host restarts (keeping them longer is the run ledger's job). */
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
