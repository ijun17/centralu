
export type AppToolSpec = {
  name: string
  title?: string
  description?: string
  inputSchema: Record<string, unknown>
  annotations?: {
    title?: string
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  }
  _meta?: Record<string, unknown>
}

export type AppToolResult = {
  content: unknown[]
  isError?: boolean
  structuredContent?: Record<string, unknown>
}

export type AttachedApp = {
  name: string
  server: string
  appId: string
  tools: AppToolSpec[] | null
}

export type SessionApps = {
  current(): AttachedApp[]
  noteCall(callId: string, app: string, tool: string, args: unknown): void
  callEnded(callId?: string): void
  cancelAll(): void
  close(): void
}

export type SessionAppEntry = AttachedApp & { title: string; description: string }

export type AppCallOpts = { signal?: AbortSignal; waitMs?: number; callId?: string; onRun?: (runId: string) => void }

export type PlannedCall = { ref: { projectId: string | null; appId: string }; title: string; elsewhere: boolean } | { refused: string }

export type SessionAppTools = {
  ready?(): Promise<void>
  current(): SessionAppEntry[]
  tools(server: string): Promise<AppToolSpec[]>
  call(server: string, tool: string, args: Record<string, unknown>, opts?: AppCallOpts): Promise<AppToolResult>
  planned(server: string, tool: string, args: Record<string, unknown>): Promise<PlannedCall>
}

export const BRIDGE_ANSWER_MS = 240_000
