import { goalStatusWords } from '@cc/protocol'
import type { EventSink } from '../contract.js'
import { adapterNotice } from '../session-kit.js'

export type SlashCommandsHost = {
  readonly sessionId: string
  emit: EventSink
  request<T = unknown>(method: string, params?: unknown): Promise<T>
  threadId(): string | null
}

export type SlashCommandRun = { request: Promise<unknown>; blocks?: 'compact' | 'review' }

export class CodexSlashCommands {
  constructor(private readonly host: SlashCommandsHost) {}

  run(text: string): SlashCommandRun | null {
    if (text.trim() === '/compact') {
      return { request: this.host.request('thread/compact/start', { threadId: this.host.threadId() }), blocks: 'compact' }
    }
    if (text.trim() === '/review' || text.trim().startsWith('/review ')) {
      const instructions = text.trim().slice('/review'.length).trim()
      const request = this.host.request('review/start', {
        threadId: this.host.threadId(),
        target: instructions ? { type: 'custom', instructions } : { type: 'uncommittedChanges' },
      })
      return { request, blocks: 'review' }
    }
    if (text.trim() === '/goal' || text.trim().startsWith('/goal ')) {
      const arg = text.trim().slice('/goal'.length).trim()
      const say = (line: string) => this.host.emit(adapterNotice(this.host.sessionId, line))
      if (!arg) {
        const request = this.host
          .request<{ goal: { objective?: string; status?: string } | null }>('thread/goal/get', {
            threadId: this.host.threadId(),
          })
          .then((r) =>
            say(
              r.goal ? `Goal (${goalStatusWords(r.goal.status ?? 'active')}): ${r.goal.objective ?? ''}` : 'No goal set.',
            ),
          )
        return { request }
      }
      if (arg === 'clear') {
        return { request: this.host.request('thread/goal/clear', { threadId: this.host.threadId() }).then(() => say('Goal cleared.')) }
      }
      const setGoal = () =>
        this.host.request<{ goal?: { status?: string } }>('thread/goal/set', {
          threadId: this.host.threadId() as string,
          objective: arg,
        })
      const statusOf = (r: { goal?: { status?: string } }) =>
        typeof r?.goal?.status === 'string' ? r.goal.status : 'active'
      const request = setGoal().then(async (first) => {
        let status = statusOf(first)
        if (status !== 'active') {
          await this.host.request('thread/goal/clear', { threadId: this.host.threadId() }).catch(() => {})
          status = statusOf(await setGoal())
        }
        say(status === 'active' ? `Goal set: ${arg}` : `Goal set (${goalStatusWords(status)}): ${arg}`)
      })
      return { request }
    }
    return null
  }

  async list(): Promise<{ name: string; description?: string; argumentHint?: string }[]> {
    const res = await this.host.request<{ data?: unknown }>('skills/list', {})
    const groups = Array.isArray(res?.data) ? res.data : []
    const out: { name: string; description?: string; argumentHint?: string }[] = [
      { name: 'compact', description: 'Summarizes the conversation to shrink context (built into codex)' },
      {
        name: 'review',
        description: 'Reviews the changed code (built into codex). If given an argument, reviews following that instruction instead',
        argumentHint: '[instruction]',
      },
    ]
    for (const g of groups) {
      const skills = (g as { skills?: unknown }).skills
      if (!Array.isArray(skills)) continue
      for (const s of skills) {
        const skill = (s ?? {}) as { name?: unknown; description?: unknown; enabled?: unknown }
        if (typeof skill.name !== 'string' || skill.enabled === false) continue
        if (out.some((c) => c.name === skill.name)) continue
        out.push({
          name: skill.name,
          description: typeof skill.description === 'string' ? skill.description : '',
        })
      }
    }
    return out
  }
}
