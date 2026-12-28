import type { ToolDefaults } from './commands/projects.js'
import { RESERVED_APP_IDS } from './app-id.js'
import type { SessionInfo } from './commands/sessions.js'
import type { ToolName } from './entities.js'

export const HANDOFF_FROM_ELSEWHERE = 'A handoff comes from a live session of the same project'

export function handoffBar(s: Pick<SessionInfo, 'kind' | 'projectId' | 'appId' | 'worktree'>): 'notOrdinary' | 'worktree' | null {
  const appOwned = !!s.appId && !RESERVED_APP_IDS.includes(s.appId)
  if (s.kind !== 'worker' || !s.projectId || appOwned) return 'notOrdinary'
  return s.worktree ? 'worktree' : null
}

export const SUMMARY_FIRST = 'Reply first with a short summary of your understanding of the current state'

const PREVIEW_LINES = 10
const PREVIEW_CHARS = 700

function notePreview(note: string): string {
  const lines: string[] = []
  for (const line of note.split('\n')) {
    if (!line.trim() && lines.length === 0) continue
    lines.push(line)
    if (lines.length >= PREVIEW_LINES) break
  }
  const head = lines.join('\n').slice(0, PREVIEW_CHARS)
  return head.length < note.trim().length ? `${head.trimEnd()}\n…` : head
}

function quotedName(name: string): string {
  return JSON.stringify(name)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export function handoffOpening(
  predecessor: string,
  note: string,
  path: string,
  extra?: { from: string; text: string },
): string {
  return [
    `You are taking over from a session named ${quotedName(predecessor)}. It wrote a handoff note for you and it is on disk, outside the project folder: \`${path}\`. Read it before anything else.`,
    '',
    'The note can be long. Read it in pieces (head, tail, byte offsets) or grep it for what you need — you do not have to pull the whole file into one turn.',
    '',
    'It begins:',
    '',
    notePreview(note)
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n'),
    '',
    ...(extra?.text.trim()
      ? [
          `${extra.from} started this handoff and adds, for after you have read the note:`,
          '',
          extra.text
            .trim()
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n'),
          '',
        ]
      : []),
    `${SUMMARY_FIRST}, in the language the note uses.`,
  ].join('\n')
}

export function heirSettings(
  original: Pick<SessionInfo, 'tool' | 'model' | 'effort' | 'verbosity' | 'serviceTier' | 'permissionPreset'>,
  tool: ToolName,
  remembered: ToolDefaults,
): { tool: ToolName; model?: string; effort?: string; verbosity?: string; serviceTier?: string; permissionPreset: SessionInfo['permissionPreset'] } {
  const same = tool === original.tool
  const model = (same ? original.model : null) ?? remembered.model
  const effort = (same ? original.effort : null) ?? remembered.effort
  return {
    tool,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(same && original.verbosity ? { verbosity: original.verbosity } : {}),
    ...(same && original.serviceTier ? { serviceTier: original.serviceTier } : {}),
    permissionPreset: original.permissionPreset,
  }
}
