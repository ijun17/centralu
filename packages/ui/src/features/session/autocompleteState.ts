import type { CommandInfo } from '@cc/protocol/client'
import type { Loaded } from '../../app/useLoad.js'

export type Skills = { sessionId: string; ready: boolean; commands: CommandInfo[] }

export type SkillsView = {
  commands: CommandInfo[]
  loading: boolean
  note: string | null
}

export const SKILLS_NOT_READY = 'Skills are not ready yet'

export function skillsView(sessionId: string, loaded: Loaded<Skills>): SkillsView {
  const answer = loaded.data?.sessionId === sessionId ? loaded.data : null
  if (answer?.ready) return { commands: answer.commands, loading: false, note: null }
  const commands = answer?.commands ?? []
  if (loaded.error !== null && !loaded.loading) return { commands, loading: false, note: `Could not load skills: ${loaded.error}` }
  if (loaded.loading || !answer) return { commands, loading: true, note: null }
  return { commands, loading: false, note: SKILLS_NOT_READY }
}

export type FileAnswer = {
  key: string
  projectId: string
  query: string
  list: { path: string; name: string }[]
  error: string | null
}

export type FilesView = {
  list: { path: string; name: string }[]
  stale: boolean
  note: string | null
}

export function filesView(input: {
  fileKey: string | null
  projectId: string
  query: string | null
  answer: FileAnswer | undefined
  gaveUp: string | null
}): FilesView {
  const { fileKey, projectId, query, answer, gaveUp } = input
  const sameProject = answer !== undefined && answer.projectId === projectId
  const narrowsNothing =
    sameProject && answer.error === null && answer.list.length === 0 && query !== null && query.startsWith(answer.query)
  const stale = fileKey !== null && answer?.key !== fileKey && !narrowsNothing && gaveUp !== fileKey
  const list = sameProject && fileKey !== null && (answer.key === fileKey || stale) ? answer.list : []
  const failed = sameProject && fileKey !== null && answer.key === fileKey && answer.error !== null
  return { list, stale, note: failed ? `Could not search files: ${answer.error}` : null }
}
