import type { ApprovalDecision } from '@cc/protocol'
import { AlwaysAllowRules } from '../always-allow.js'

export type GrantAnswer = { readonly grant: 'allow' | 'deny'; readonly by: 'own' | 'auto' | 'always' } | { readonly grant: 'ask' }

export type GrantQuery = {
  readonly ownTool?: boolean
  readonly auto: boolean
  readonly alwaysAllowKey: string | (() => string)
}

export class Grants {
  private readonly rules = new AlwaysAllowRules()

  constructor(private readonly auto: 'allow' | 'deny' | null) {}

  applyRules(matchers: readonly string[]): void {
    this.rules.addAll(matchers)
  }

  answered(decision: ApprovalDecision, matcher: string | undefined): void {
    if (decision === 'always' && matcher) this.rules.add(matcher)
  }

  decide(q: GrantQuery): GrantAnswer {
    if (q.ownTool) return { grant: 'allow', by: 'own' }
    if (q.auto && this.auto) return { grant: this.auto, by: 'auto' }
    const key = typeof q.alwaysAllowKey === 'function' ? q.alwaysAllowKey() : q.alwaysAllowKey
    return key && this.rules.allows(key) ? { grant: 'allow', by: 'always' } : { grant: 'ask' }
  }
}
