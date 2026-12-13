import type { ClaudeMessage } from './json.js'

export const sdk = (m: unknown): ClaudeMessage => m as ClaudeMessage
