import type { SDKActiveGoalMessage, SDKAssistantMessage, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { isObj } from '../../kernel/json-value.js'

export type Json = Record<string, unknown>
export { str } from '../../kernel/json-value.js'

export type ClaudeMessage = SDKMessage | SDKActiveGoalMessage

type Loose<T> = { readonly [K in keyof T]?: unknown }

type LooseBlock<B> = B extends { type: infer K } ? { readonly type: K } & Loose<Omit<B, 'type'>> : never

type SdkUsage = SDKAssistantMessage['message']['usage']
type SdkBlock = SDKAssistantMessage['message']['content'][number] | Exclude<SDKUserMessage['message']['content'], string>[number]

export type ContentBlock = LooseBlock<SdkBlock>

export type AssistantBody = { readonly content: readonly ContentBlock[]; readonly id?: unknown; readonly usage?: Loose<SdkUsage> | null }

type UserBody = { readonly content: string | readonly ContentBlock[] }

export type UserRead = { readonly message: UserBody; readonly tool_use_result?: unknown }

export type UsageRead = Loose<SdkUsage>

export function messageBlocks(message: { readonly content?: string | readonly ContentBlock[] } | null | undefined): ReadBlock[] {
  return blocksOf(message?.content)
}

export function blocksOf(content: unknown): ReadBlock[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return Array.isArray(content) ? content.filter(isContentBlock) : []
}

const READ_TYPES = ['text', 'thinking', 'tool_use', 'tool_result'] as const satisfies readonly ContentBlock['type'][]

export type ReadBlock = Extract<ContentBlock, { readonly type: (typeof READ_TYPES)[number] }>

function isContentBlock(v: unknown): v is ReadBlock {
  return isObj(v) && READ_TYPES.some((t) => t === v.type)
}

export function contentBlocks(m: Json): Json[] {
  const message = m.message
  const content = isObj(message) ? message.content : undefined
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return Array.isArray(content) ? content.filter(isObj) : []
}
