import type { NormalizedEvent } from '@cc/protocol'
import { AcpNormalizer } from '../acp/normalize.js'
import { readToolCall, type AcpToolShape } from '../acp/profile.js'
import { SessionUpdate } from '../acp/wire.js'
import { agyMcpCall, readAgyCall } from '../antigravity/shape.js'
import { ClaudeStreamNormalizer } from '../claude/normalize.js'
import { normalizeNotification } from '../codex/normalize.js'
import { grokMcpCall, readGrokCall } from '../grok/shape.js'
import { openCodeMcpCall, readOpenCodeCall } from '../opencode/tool-call.js'
import { recordingAt } from './replay.test-helpers.js'

export type Frame = Record<string, unknown>
type ReadFrames = (frames: readonly Frame[]) => NormalizedEvent[]

const acp = (shape: AcpToolShape): ReadFrames => (frames) => {
  const n = new AcpNormalizer('s', shape.mcpCallOf)
  return frames.flatMap((f) => {
    const u = SessionUpdate.safeParse((f.params as { update?: unknown } | undefined)?.update)
    return u.success ? n.update(u.data.sessionUpdate === 'tool_call' || u.data.sessionUpdate === 'tool_call_update' ? readToolCall(shape, u.data) : u.data) : []
  })
}

export const EVENTS_OF = {
  claude: (frames) => {
    const n = new ClaudeStreamNormalizer('s')
    return frames.flatMap((f) => n.push(f as never))
  },
  codex: (frames) => frames.flatMap((f) => (typeof f.method === 'string' ? normalizeNotification('s', { method: f.method, params: f.params }) : [])),
  opencode: acp({ readCall: readOpenCodeCall, mcpCallOf: openCodeMcpCall }),
  grok: acp({ readCall: readGrokCall, mcpCallOf: grokMcpCall }),
  antigravity: acp({ readCall: readAgyCall, mcpCallOf: agyMcpCall }),
} satisfies Record<string, ReadFrames>

export const receivedFrames = (recording: string): Frame[] =>
  recordingAt(new URL(`../${recording}.jsonl`, import.meta.url)).frames.flatMap((f) => (f.dir === 'in' && f.msg ? [f.msg] : []))
