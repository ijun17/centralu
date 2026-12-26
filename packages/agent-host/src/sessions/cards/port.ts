import type { AskChange } from '../change-card.js'
import type { ApprovalRules, ApprovalRulesHost } from './approval-rules.js'
import type { HostCards, HostCardsHost, HostCardsOwn } from './host-cards.js'

export type { HostAsk, HostAskAnswer } from './host-cards.js'

export type SessionCards = {
  readonly askChange: AskChange
  readonly hostCards: Pick<HostCards, 'askHost' | 'answerHostAsk' | 'endHostAsks' | 'answeredApprovals' | 'watchRaised' | 'queued' | 'raiseNext' | 'waiting'>
  readonly approvalRules: Pick<ApprovalRules, 'rulesFor' | 'rememberAlways' | 'listApprovalRules' | 'deleteApprovalRule'>
}

export type CardsDeps = { readonly host: HostCardsHost & ApprovalRulesHost; readonly own: () => HostCardsOwn }
