import type { SessionHandle } from '../adapters/contract.js'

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
