import { NO_PATH, type ApprovalDetail } from './entities.js'

export function alwaysAllowKey(detail: ApprovalDetail): string {
  if (detail.kind === 'command') {
    if (detail.unsandboxed || detail.network || detail.stdin) return ''
    const command = detail.command.trim()
    return command.endsWith('*') ? '' : command
  }
  if (detail.kind === 'file_edit' && detail.path.trim() !== '' && detail.path !== NO_PATH) return detail.path
  return ''
}

export function matchesAllowRule(key: string, matcher: string): boolean {
  return key === matcher
}
