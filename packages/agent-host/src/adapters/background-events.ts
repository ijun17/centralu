import { BACKGROUND_TASK_LABEL, oneLineText, type BackgroundTask, type NormalizedEvent } from '@cc/protocol'

export const BACKGROUND_SUMMARY_CHARS = 300
export const GOAL_ID = 'goal'

export function endedSummary(text: string | undefined): { summary?: string } {
  const summary = (text ?? '').slice(0, BACKGROUND_SUMMARY_CHARS)
  return summary ? { summary } : {}
}

const NONE: ReadonlySet<string> = new Set()

const KIND_WORDS: Record<BackgroundTask['kind'], string> = { agent: 'agent', shell: 'shell', mcp: 'MCP task', other: 'task' }

export const endedTaskName = (t: Pick<BackgroundTask, 'kind' | 'description'>): string =>
  `Background ${KIND_WORDS[t.kind]} "${oneLineText(t.description, 80)}"`

function endedNotice(sessionId: string, t: BackgroundTask): NormalizedEvent[] {
  if (t.status !== 'failed' && t.status !== 'stopped') return []
  const why = t.summary ? `: ${oneLineText(t.summary, BACKGROUND_SUMMARY_CHARS)}` : ''
  return [
    {
      type: 'notice',
      sessionId,
      level: t.status === 'failed' ? 'warning' : 'info',
      text: `${endedTaskName(t)} ${t.status}${why}`,
      from: 'Centralu',
      label: BACKGROUND_TASK_LABEL,
    },
  ]
}

export class BackgroundEvents {
  private last = '[]'

  constructor(private readonly sessionId: string) {}

  event(live: BackgroundTask[], ended: BackgroundTask[] = [], snapshot = false, carded: ReadonlySet<string> = NONE): NormalizedEvent[] {
    const key = JSON.stringify(live)
    if (key === this.last && ended.length === 0 && !snapshot) return []
    this.last = key
    return [
      {
        type: 'background_tasks',
        ...(snapshot ? { snapshot: true as const } : {}),
        sessionId: this.sessionId,
        live,
        ...(ended.length ? { ended } : {}),
      },
      ...ended.flatMap((t) => (t.parentCallId !== undefined && carded.has(t.parentCallId) ? [] : endedNotice(this.sessionId, t))),
    ]
  }
}
