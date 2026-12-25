import { loadRecording, newestVersion, recordedFolders } from '../frames/replay.test-helpers.js'
import { ClaudeAdapter, type ClaudeAdapterOptions } from './index.js'
import type { ClaudeMessage } from './json.js'

export const CLAUDE_RECORDINGS = `${import.meta.dirname}/recordings`

export const CLAUDE_CLI = { platform: 'linux', executable: () => '/usr/local/bin/claude' } satisfies ClaudeAdapterOptions

export const replayedClaudeAdapter = (): ClaudeAdapter => new ClaudeAdapter(CLAUDE_CLI)

export const CLAUDE_REPLAY_SESSION = { noSettingFiles: true, model: 'haiku' } as const

export const recordedVersion = (scenario?: string): string => newestVersion(CLAUDE_RECORDINGS, scenario)

const fileOf = (scenario: string, version = recordedVersion(scenario)): string => recordedFolders(CLAUDE_RECORDINGS).find((f) => f.dir === version)!.file(scenario)

const CONTROL = new Set(['control_request', 'control_response', 'control_cancel_request', 'keep_alive'])

export function recordedMessages(scenario: string, version?: string): ClaudeMessage[] {
  const recording = loadRecording(fileOf(scenario, version))
  return recording.frames.flatMap((f) => (f.dir === 'in' && f.msg && !CONTROL.has(String(f.msg.type)) ? [f.msg as unknown as ClaudeMessage] : []))
}

export const recordedWhere = (scenario: string, pick: (m: Record<string, unknown>) => boolean, version?: string): ClaudeMessage[] =>
  recordedMessages(scenario, version).filter((m) => pick(m as unknown as Record<string, unknown>))

export function recordedThinking(scenario: string): Record<'thoughts' | 'notes', { id: string; text: string }[]> {
  const found: ReturnType<typeof recordedThinking> = { thoughts: [], notes: [] }
  let before = ''
  for (const m of recordedMessages(scenario)) {
    if (m.type !== 'assistant') continue
    const id = m.message.id
    for (const block of m.message.content) {
      if (block.type === 'thinking') found[before === id ? 'notes' : 'thoughts'].push({ id, text: block.thinking })
      before = block.type === 'thinking' ? id : ''
    }
  }
  return found
}

export function recordedApprovals(scenario: string): { tool: string; input: Record<string, unknown> }[] {
  const recording = loadRecording(fileOf(scenario))
  return recording.frames.flatMap((f) => {
    const request = (f.msg as { type?: string; request?: { subtype?: string; tool_name?: string; input?: Record<string, unknown> } } | undefined)?.request
    return f.dir === 'in' && f.msg?.type === 'control_request' && request?.subtype === 'can_use_tool' ? [{ tool: String(request.tool_name), input: request.input ?? {} }] : []
  })
}
