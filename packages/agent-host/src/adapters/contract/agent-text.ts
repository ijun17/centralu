import { isAssistantKind, type SessionInfo } from '@cc/protocol'
import type { CreateSessionOpts } from '../contract.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from './system-prompt.js'

/** The approved skills as one section of the Assistant's role text, the same on every tool (#71) */
function skillsSection(skills: readonly { name: string; content: string }[]): string {
  if (skills.length === 0) return ''
  return (
    '\n\n## Approved skills (procedures the person has approved — follow them in the matching situation)\n' +
    skills.map((s) => `### ${s.name}\n${s.content}`).join('\n\n')
  )
}

/**
 * A session's role lines at every start: the Assistant's, with the approved skills (#71) and, in a new process, the past
 * conversation. Any other session has none: a project's standing instructions are its AGENTS.md, which travels with it
 */
export function sessionRole(m: Pick<SessionInfo, 'kind'>, parts: { skills: () => readonly { name: string; content: string }[]; past: string }): string | undefined {
  return isAssistantKind(m.kind) ? ASSISTANT_PROMPT + skillsSection(parts.skills()) + parts.past : undefined
}

/**
 * The one text a session's agent is told about Centralu, the same on every tool (docs/agent-host/tool-profiles.md "One system
 * prompt"): the shared lines when its tools reach it (`served`), then its role's. Claude takes it as its appended system prompt,
 * Codex as developer instructions, Antigravity and Grok in their session meta, and OpenCode and Cursor before the conversation's first prompt
 */
export function agentTextOf(opts: Pick<CreateSessionOpts, 'centraluTools' | 'systemPromptAppend'>, served = !!opts.centraluTools): string | undefined {
  return [served ? SHARED_PROMPT : undefined, opts.systemPromptAppend].filter(Boolean).join('\n\n') || undefined
}
