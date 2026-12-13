import { z } from 'zod'

const SESSION_ID_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/

export const SessionId = z.string().regex(SESSION_ID_RE, 'Not a session id')
export type SessionId = z.infer<typeof SessionId>

export function isSessionId(value: string): boolean {
  return SESSION_ID_RE.test(value)
}

export const ProjectId = z.string().regex(SESSION_ID_RE, 'Not a project id')
export type ProjectId = z.infer<typeof ProjectId>

export const isProjectId = isSessionId

export const ToolName = z.string().min(1)
export type ToolName = z.infer<typeof ToolName>

export const AppId = z.string()
export type AppId = z.infer<typeof AppId>
