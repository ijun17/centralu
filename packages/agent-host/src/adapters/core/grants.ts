import type { ApprovalDecision } from '@cc/protocol'
import { AlwaysAllowRules } from '../always-allow.js'

/**
 * The decision order every tool's approvals pass (docs/plans/session-core.md §2.7, #1654): Centralu's own tool → `auto` →
 * a rule the person saved ("always") → ask, the first step that answers deciding, at once. `auto`'s deny comes after
 * Centralu's own tool on purpose (#382)
 */

/** The order's answer: allowed or denied by a step (`own` Centralu's tool, `auto`, `always`), or `ask` (the tool raises its card) */
export type GrantAnswer = { readonly grant: 'allow' | 'deny'; readonly by: 'own' | 'auto' | 'always' } | { readonly grant: 'ask' }

/** A call as the decision order reads it, built by the tool from its own request */
export type GrantQuery = {
  /** Centralu's own tool, vouched for under every preset (#382): Claude by name with its server given, ACP by profile */
  readonly ownTool?: boolean
  /** The preset the call is decided under is `auto` */
  readonly auto: boolean
  /** The key a saved rule is matched against (`alwaysAllowKey`), or how to read it when the step is reached; empty: no rule can match */
  readonly alwaysAllowKey: string | (() => string)
}

/** One session's grants: the order, the person's saved rules, and what `auto` answers for this tool */
export class Grants {
  private readonly rules = new AlwaysAllowRules()

  /** `auto`: what it answers for a call that reaches the order (Claude `deny`, ACP `allow`, Codex null: no request comes) */
  constructor(private readonly auto: 'allow' | 'deny' | null) {}

  /** The rules saved before this session started ("always" survives a restart) */
  applyRules(matchers: readonly string[]): void {
    this.rules.addAll(matchers)
  }

  /** A card's answer: "always" with a matcher remembers it; one without allows that call only (`always-allow.ts`) */
  answered(decision: ApprovalDecision, matcher: string | undefined): void {
    if (decision === 'always' && matcher) this.rules.add(matcher)
  }

  /** The order's answer for one call */
  decide(q: GrantQuery): GrantAnswer {
    if (q.ownTool) return { grant: 'allow', by: 'own' }
    if (q.auto && this.auto) return { grant: this.auto, by: 'auto' }
    const key = typeof q.alwaysAllowKey === 'function' ? q.alwaysAllowKey() : q.alwaysAllowKey
    return key && this.rules.allows(key) ? { grant: 'allow', by: 'always' } : { grant: 'ask' }
  }
}
