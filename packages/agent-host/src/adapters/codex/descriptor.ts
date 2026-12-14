import type { ToolDescriptor } from '@cc/protocol'

export const CODEX_DESCRIPTOR: ToolDescriptor = {
  name: 'codex',
  label: 'Codex',
  mark: 'X',
  install: 'npm i -g @openai/codex',
  login: 'codex login',
}
