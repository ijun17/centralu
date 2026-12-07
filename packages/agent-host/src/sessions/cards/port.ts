import type { ApprovalRules, ApprovalRulesHost } from './approval-rules.js'
import type { CardRests } from './card-rest.js'
import type { HostCards, HostCardsHost } from './host-cards.js'

export type { HostAsk, HostAskAnswer, HostCardsHost } from './host-cards.js'

/** The cards and the remembered approvals (docs/architecture.md §2), as the other modules take them from `wire()` */
export type SessionCards = {
  /** The cards the host raises in a session's approval slot: raised (`askHost`, the one raise), answered and closed */
  readonly hostCards: Pick<HostCards, 'askHost' | 'isHostAsk' | 'answerHostAsk' | 'endHostAsks' | 'answeredApprovals' | 'watchRaised' | 'raiseHostAsks'>
  /** The rest a card raised between turns was raised in, written to the store */
  readonly cardRests: Pick<CardRests, 'restore' | 'turnAsked' | 'note' | 'restAfter' | 'forget'>
  /** The remembered "always allow" answers: written, read for a launch, listed and deleted in Settings */
  readonly approvalRules: Pick<ApprovalRules, 'rulesFor' | 'rememberAlways' | 'listApprovalRules' | 'deleteApprovalRule'>
}

/** What the module is built from: the session manager's members it reaches, read when used */
export type CardsDeps = { readonly host: HostCardsHost & ApprovalRulesHost }
