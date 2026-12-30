import type { ToolDescriptor } from '@cc/protocol'

export const CLAUDE_DESCRIPTOR: ToolDescriptor = {
  name: 'claude',
  label: 'Claude Code',
  mark: 'C',
  install: 'npm i -g @anthropic-ai/claude-code',
  login: 'claude auth login',
  limitResetsPage: { name: 'claude.ai', url: 'https://claude.ai/settings/usage' },
}
