import type { AskChange } from '../change-card.js'
import type { ApprovalRules, ApprovalRulesHost } from './approval-rules.js'
import type { CardRests } from './card-rest.js'
import type { HostCards, HostCardsHost, HostCardsOwn } from './host-cards.js'

export type { HostAsk, HostAskAnswer, HostCardsHost } from './host-cards.js'

export type SessionCards = {
  readonly askChange: AskChange
  readonly hostCards: Pick<HostCards, 'askHost' | 'isHostAsk' | 'answerHostAsk' | 'endHostAsks' | 'answeredApprovals' | 'watchRaised' | 'raiseHostAsks'>
  readonly cardRests: Pick<CardRests, 'restore' | 'turnAsked' | 'note' | 'restAfter' | 'forget'>
  readonly approvalRules: Pick<ApprovalRules, 'rulesFor' | 'rememberAlways' | 'listApprovalRules' | 'deleteApprovalRule'>
}

export type CardsDeps = { readonly host: HostCardsHost & ApprovalRulesHost; readonly own: () => HostCardsOwn }
