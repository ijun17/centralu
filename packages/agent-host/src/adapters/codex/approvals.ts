import { asObj, str } from '../../kernel/json-value.js'
import { type ApprovalDetail } from '@cc/protocol'
import { fileEditDetail, type FileChange } from '../file-changes.js'
import { changeKindOf } from './items.js'
import { paramsOf } from './params.js'

export function approvalDetailFrom(
  method: string,
  params: Record<string, unknown>,
  itemChanges?: readonly FileChange[],
): ApprovalDetail {
  if (method === 'item/commandExecution/requestApproval') {
    const item = asObj(params.item)
    const p = paramsOf({ params }, 'item/commandExecution/requestApproval')
    const net = asObj(p.networkApprovalContext)
    return {
      kind: 'command',
      command: str(item.command) || str(p.command),
      cwd: str(item.cwd) || str(p.cwd),
      ...(str(p.reason) ? { reason: str(p.reason) } : {}),
      ...(str(net.host) ? { network: { host: str(net.host), protocol: str(net.protocol) } } : {}),
      ...(str(p.kind) === 'writeStdin' ? { stdin: true } : {}),
    }
  }
  if (method === 'item/fileChange/requestApproval') return fileEditDetail(itemChanges ?? [])
  if (method === 'applyPatchApproval') {
    const changes = Object.entries(asObj(params.fileChanges)).map(([path, c]) => ({
      path,
      diff: str(asObj(c).unified_diff) || str(asObj(c).content),
      ...changeKindOf(asObj(c)),
    }))
    return fileEditDetail(changes)
  }
  return { kind: 'other', raw: JSON.stringify(params).slice(0, 2000) }
}

export function toCodexDecision(decision: 'allow' | 'deny' | 'always'): string {
  if (decision === 'deny') return 'decline'
  if (decision === 'always') return 'acceptForSession'
  return 'accept'
}
