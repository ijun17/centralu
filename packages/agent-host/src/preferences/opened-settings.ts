import type { SessionHandle } from '../adapters/contract.js'

/**
 * The settings a tool's conversation turned out to run with when it was opened (#1369, `SessionHandle.takeOpenedSettings`)
 * that the session's record takes, returned before the session is registered as running. A conversation
 * started elsewhere keeps the model it was started with, and a Codex thread resumed without a model runs that one: the record
 * follows what runs, so the screen never names a model other than the one running. `launched` is what the process received
 * (read once, before it came up, see `wake`): it becomes what the process runs, so a later comparison (`settingsDrifted`) means
 * what it says. A field the person changed while the process came up (the record no longer equals `launched`) keeps their value
 * in the record: the restart that follows applies it over the tool's. A field the record leaves on the tool's default (null) is
 * adopted only for a conversation taken over from elsewhere (`imported`): a session started here on the default keeps showing
 * "default", and Codex answers a default with a concrete value that is not a choice anyone made.
 */
export function adoptOpenedSettings(
  handle: Pick<SessionHandle, 'takeOpenedSettings'>,
  record: Readonly<{ model: string | null; effort: string | null }>,
  launched: { model: string | null; effort: string | null },
  imported: boolean,
): { model?: string | null; effort?: string | null } {
  const taken: { model?: string | null; effort?: string | null } = {}
  const opened = handle.takeOpenedSettings?.()
  if (!opened) return taken
  for (const key of ['model', 'effort'] as const) {
    if (opened[key] === launched[key]) continue
    if (launched[key] === null && !imported) continue
    const chosenMeanwhile = record[key] !== launched[key]
    launched[key] = opened[key]
    if (chosenMeanwhile) continue
    taken[key] = opened[key]
  }
  return taken
}
