import { loadRecording, newestVersion, recordedFolders, type Recording } from '../frames/replay.test-helpers.js'

export const CODEX_RECORDINGS = `${import.meta.dirname}/recordings`

export const CODEX_REPLAY_SESSION = { model: 'gpt-5.6-luna', effort: 'low' } as const

const threadConfig = (recording: Recording): { mcp_servers?: Record<string, unknown>; project_doc_max_bytes?: number } | undefined =>
  (recording.frames.find((f) => f.dir === 'out' && f.msg?.method === 'thread/start')?.msg?.params as { config?: object } | undefined)?.config

export const hasCentraluBridge = (recording: Recording): boolean => threadConfig(recording)?.mcp_servers?.centralu !== undefined

export const wasProjectTrusted = (recording: Recording): boolean => threadConfig(recording)?.project_doc_max_bytes !== 0

export const recordedVersion = (scenario = 'basic'): string => newestVersion(CODEX_RECORDINGS, scenario)

const fileOf = (scenario: string): string => recordedFolders(CODEX_RECORDINGS).find((f) => f.dir === recordedVersion(scenario))!.file(scenario)

export type Frame = { dir: 'in' | 'out'; msg: Record<string, unknown> }

export function recordedFrames(scenario: string): Frame[] {
  return loadRecording(fileOf(scenario)).frames.flatMap((f) => (f.dir !== 'exit' && f.msg ? [{ dir: f.dir, msg: f.msg }] : []))
}

export function recordedSkillsList(): Record<string, unknown> {
  for (const name of recordedFolders(CODEX_RECORDINGS).find((f) => f.dir === recordedVersion())!.names) {
    const result = recordedAnswers(name, 'skills/list')[0]?.result
    if (result) return result
  }
  throw new Error('no recording made through a host holds an answer to skills/list')
}

export const recordedNotifications = (scenario: string, method?: string): { method: string; params?: unknown }[] =>
  recordedFrames(scenario).flatMap((f) => (f.dir === 'in' && typeof f.msg.method === 'string' && f.msg.id === undefined && (method === undefined || f.msg.method === method) ? [{ method: f.msg.method, params: f.msg.params }] : []))

export const recordedServerRequests = (scenario: string): { id: number | string; method: string; params?: unknown }[] =>
  recordedFrames(scenario).flatMap((f) => (f.dir === 'in' && typeof f.msg.method === 'string' && (typeof f.msg.id === 'string' || typeof f.msg.id === 'number') ? [{ id: f.msg.id, method: f.msg.method, params: f.msg.params }] : []))

export function recordedAnswers(scenario: string, method: string): { result?: Record<string, unknown>; error?: unknown }[] {
  const frames = recordedFrames(scenario)
  const asked = new Set(frames.flatMap((f) => (f.dir === 'out' && f.msg.method === method ? [String(f.msg.id)] : [])))
  return frames.flatMap((f) => (f.dir === 'in' && f.msg.method === undefined && asked.has(String(f.msg.id)) ? [{ result: f.msg.result as Record<string, unknown> | undefined, error: f.msg.error }] : []))
}
