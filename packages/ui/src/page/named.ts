import type { AppState } from '../store/state.js'
import { projectLabelOf } from '../store/names.js'

export function sessionNamed(s: Pick<AppState, 'sessions' | 'assistantId'>, named: string): string | undefined {
  if (s.sessions[named]) return named
  return Object.values(s.sessions).find((x) => x.name === named)?.id ?? (named.toLowerCase() === 'assistant' ? (s.assistantId ?? undefined) : undefined)
}

export const projectNamed = ({ projects }: Pick<AppState, 'projects'>, named: string): string | undefined => (projects[named] ? named : Object.keys(projects).find((id) => projectLabelOf(projects, id) === named))
