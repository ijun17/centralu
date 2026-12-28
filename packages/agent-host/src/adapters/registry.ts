import type { ToolName } from '@cc/protocol'
import { AntigravityAdapter, antigravityProfile } from './antigravity/index.js'
import { ClaudeAdapter } from './claude/index.js'
import { CodexAdapter } from './codex/index.js'
import { GrokAdapter } from './grok/index.js'
import { OpenCodeAdapter } from './opencode/index.js'
import type { ShippedAdapter } from './contract.js'
import type { SandboxGit } from './codex/sandbox.js'

export function createAdapters(opts: { openUrl?: (url: string) => void; claudeUserSettings?: boolean; git: SandboxGit }): Map<ToolName, ShippedAdapter> {
  const all: ShippedAdapter[] = [
    new ClaudeAdapter({ userSettings: opts.claudeUserSettings ?? true }),
    new CodexAdapter({ git: opts.git, ...(opts.openUrl ? { openUrl: opts.openUrl } : {}) }),
    new OpenCodeAdapter(),
    new AntigravityAdapter(antigravityProfile(opts.openUrl ? { signIn: { openUrl: opts.openUrl } } : {})),
    new GrokAdapter(),
  ]
  return new Map(all.map((a) => [a.tool, a]))
}
