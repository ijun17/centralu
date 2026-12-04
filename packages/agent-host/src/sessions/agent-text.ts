import { isAssistantKind, type SessionInfo } from '@cc/protocol'
import type { CreateSessionOpts } from '../adapters/contract.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from '../tools/system-prompt.js'

/**
 * A session's role lines at every start: the Assistant's, with the approved skills (#71) and, in a new process, the past
 * conversation. A session another session started gets the person's standing instructions for such sessions in its project
 * (#1161 item 2, `ProjectInfo.agentInstructions`), said to be the person's so it tells them apart from its task. Any other has none.
 */
export function sessionRole(m: Pick<SessionInfo, 'kind' | 'askedBy'>, parts: { skills: () => string; past: string; instructions: () => string }): string | undefined {
  if (isAssistantKind(m.kind)) return ASSISTANT_PROMPT + parts.skills() + parts.past
  const t = m.askedBy ? parts.instructions().trim() : ''
  return t ? `The person's standing instructions for sessions started in this project, from the project's settings on this computer:\n${t}` : undefined
}

/**
 * The one text a session's agent is told about Centralu, the same on every tool (docs/agent-host/tool-profiles.md "One system
 * prompt"): the shared lines when its tools reach it (`served`), then its role's. Claude takes it as its appended system prompt,
 * Codex as developer instructions, Antigravity in its session meta, and OpenCode and Cursor before the conversation's first prompt
 */
export function agentTextOf(opts: Pick<CreateSessionOpts, 'centraluTools' | 'systemPromptAppend'>, served = !!opts.centraluTools): string | undefined {
  return [served ? SHARED_PROMPT : undefined, opts.systemPromptAppend].filter(Boolean).join('\n\n') || undefined
}
