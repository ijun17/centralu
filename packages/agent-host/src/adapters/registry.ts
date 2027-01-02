import type { ToolName } from '@cc/protocol'
import { AntigravityAdapter } from './antigravity/index.js'
import { ClaudeAdapter } from './claude/index.js'
import { CodexAdapter } from './codex/index.js'
import { GrokAdapter } from './grok/index.js'
import { OpenCodeAdapter } from './opencode/index.js'
import type { ShippedAdapter } from './contract.js'

export { removeOwnPrograms } from './antigravity/install.js'
export { checkFromShell } from './own/check-agent.js'

export function createAdapters(opts: { openUrl?: (url: string) => void; claudeUserSettings?: boolean } = {}): Map<ToolName, ShippedAdapter> {
  const all: ShippedAdapter[] = [
    new ClaudeAdapter({ userSettings: opts.claudeUserSettings ?? true }),
    new CodexAdapter(opts.openUrl ? { openUrl: opts.openUrl } : {}),
    new OpenCodeAdapter(),
    new AntigravityAdapter(),
    new GrokAdapter(),
  ]
  return new Map(all.map((a) => [a.tool, a]))
}
