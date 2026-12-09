// The words of a handoff, shared by the window's session menu and the Assistant's handoff_session (#694).

import type { ToolDefaults } from './commands/projects.js'
import type { SessionInfo } from './commands/sessions.js'
import type { ToolName } from './entities.js'

/** A handoff's original is a live session of the project the successor starts in (#1487) */
export const HANDOFF_FROM_ELSEWHERE = 'A handoff comes from a live session of the same project'

/** What a successor does first, as the handoff's first message and the handoff record both ask it */
export const SUMMARY_FIRST = 'Reply first with a short summary of your understanding of the current state'

/** Enough to tell what happened, not enough to carry the note itself */
const PREVIEW_LINES = 10
const PREVIEW_CHARS = 700

/** Leading blank lines are skipped: markdown notes often start with one */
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

/** One line: JSON escapes control characters but not U+2028/U+2029 */
function quotedName(name: string): string {
  return JSON.stringify(name)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * The successor's first message gives the note's path, not the note (#102): a long note as a first message broke Codex
 * (measured). The preview is for whoever reads only the conversation; "read it in pieces" stops the agent pulling in
 * the whole file again. The host opens the data folder to the successor (Claude: an added working folder; Codex
 * does not block reading it).
 */
export function handoffOpening(
  predecessor: string,
  note: string,
  path: string,
  /** From whoever started the handoff when not the person (#694), placed after the opening so the note is read first */
  extra?: { from: string; text: string },
): string {
  return [
    // A person or an agent can put a newline in a name (#797)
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

/**
 * A successor's settings (#37), for the window's handoff and the Assistant's: every setting of the original when the tool stays;
 * when it changes, none of the tool-specific ones, which would fail its start or be silently wrong, and the project's remembered
 * model and effort for the new tool (`usableDefaults`), as a new session takes them. The original's preset either way
 */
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
