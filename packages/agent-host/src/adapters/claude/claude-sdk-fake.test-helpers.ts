import type { OnElicitation } from '@anthropic-ai/claude-agent-sdk'

export type CanUseTool = (
  name: string,
  input: Record<string, unknown>,
  opts?: { toolUseID?: string; signal?: AbortSignal } & Record<string, unknown>,
) => Promise<{ behavior: string; message?: string; updatedInput?: Record<string, unknown> }>
export type QueryOptions = { canUseTool?: CanUseTool; onElicitation?: OnElicitation; permissionMode?: string }

const idleQuery = (stream: object, commands: unknown[]) => ({
  ...stream,
  interrupt: async () => {},
  close: () => {},
  supportedCommands: async () => commands,
  getContextUsage: async () => undefined,
})

export const fakeClaudeSdk = (onQuery: (options: QueryOptions) => void) => ({
  query: ({ options }: { options: QueryOptions }) => {
    onQuery(options)
    return idleQuery(
      {
        async *[Symbol.asyncIterator]() {
          await new Promise(() => {})
        },
      },
      [],
    )
  },
})

export const fakeClaudeSdkWire = (messages: Record<string, unknown>[]) => ({
  query: ({ prompt }: { prompt: AsyncIterable<Record<string, unknown>> }) => {
    void (async () => {
      for await (const u of prompt) messages.push(u)
    })()
    return idleQuery({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<unknown>>(() => {}) }) }, [{ name: 'goal' }])
  },
})
