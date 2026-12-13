import { isAssistantKind, type SessionInfo } from '@cc/protocol'
import type { CreateSessionOpts } from '../contract.js'
import { ASSISTANT_PROMPT, SHARED_PROMPT } from './system-prompt.js'

function skillsSection(skills: readonly { name: string; content: string }[]): string {
  if (skills.length === 0) return ''
  return (
    '\n\n## Approved skills (procedures the person has approved — follow them in the matching situation)\n' +
    skills.map((s) => `### ${s.name}\n${s.content}`).join('\n\n')
  )
}

export function sessionRole(m: Pick<SessionInfo, 'kind'>, parts: { skills: () => readonly { name: string; content: string }[]; past: string }): string | undefined {
  return isAssistantKind(m.kind) ? ASSISTANT_PROMPT + skillsSection(parts.skills()) + parts.past : undefined
}

export function agentTextOf(opts: Pick<CreateSessionOpts, 'centraluTools' | 'systemPromptAppend'>, served = !!opts.centraluTools): string | undefined {
  return [served ? SHARED_PROMPT : undefined, opts.systemPromptAppend].filter(Boolean).join('\n\n') || undefined
}
