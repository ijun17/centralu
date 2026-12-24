import type { HookPoint, SessionInfo, ToolName } from '@cc/protocol'

export type HookSession = { id: string | null; project: string | null; kind: SessionInfo['kind']; tool: ToolName | null }

export type HookGiven = {
  'session.start': { by: 'person' | 'agent' | 'miniapp'; askedBy: string | null; worktree: boolean; machine: string | null }
  'turn.start': { source: 'person' | 'mail' | 'miniapp' | 'script' | 'centralu'; text: string }
  compact: { phase: 'filling' | 'done'; percent: number | null }
}

export type HookPart = { miniapp: string; name: string; text: string }
export type LateText = { text: string; adds: boolean }
export type HookAsked = { session: HookSession; given: HookGiven['session.start'] }
export type HookLate = { miniapp: string; name: string; asked: HookAsked; answer: Promise<LateText | null> }
export type HookAnswer = { parts: HookPart[]; refused: string | null; missed: string[]; late: HookLate[] }

export type HookPort = <P extends HookPoint>(point: P, session: HookSession, given: HookGiven[P]) => Promise<HookAnswer> | null

export type MiniappHookPort = { readonly fire: HookPort; readonly askAgain: (late: Omit<HookLate, 'answer' | 'asked'> & Partial<Pick<HookLate, 'asked'>>) => HookLate['answer']; readonly isOn: (point: HookPoint, miniapp: string, project: string | null) => boolean }

export const hookSession = (m: Pick<SessionInfo, 'id' | 'projectId' | 'kind' | 'tool'>): HookSession => ({ id: m.id, project: m.projectId, kind: m.kind, tool: m.tool })

export const hookText = (parts: readonly HookPart[]): string => parts.map((p) => p.text).join('\n\n')

export const withHookText = (text: string, added: string): string => (added ? `${text}\n\n${added}` : text)

const COMMAND = /^\/[\w:.-]+(\s|$)/

export const isCommand = (input: string): boolean => COMMAND.test(input)
