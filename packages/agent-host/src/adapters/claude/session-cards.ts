import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import type { QuestionAnswer } from '@cc/protocol'
import type { EventSink } from '../contract.js'
import { askedMcpInput, askRefused, CardIds, PendingCards } from '../session-kit.js'
import { isCentraluToolName, parseQuestions } from './permissions.js'
import { asObj } from '../../kernel/json-value.js'

type Asker = { agentID: string | undefined }

export type CardsHost = {
  readonly sessionId: string
  emit: EventSink
  ownServer(): boolean
}

const BENIGN_ASK_REASONS: readonly RegExp[] = [/^(the )?(current )?permission mode[^.]*(requires|needs)[^.]*(approval|permission)/i]

export const benignAskReason = (reason: string | undefined): boolean => reason === undefined || reason.trim() === '' || BENIGN_ASK_REASONS.some((re) => re.test(reason.trim()))

type AskCause = { matchedAskRule?: unknown; decisionReason?: string }

const REASON_CHARS = 400

export function askRefusal(toolName: string, cause: AskCause | undefined): string {
  const head = `Permission to use ${toolName} was not granted: Centralu does not ask the person`
  if (cause?.matchedAskRule) {
    const rule = asObj(cause.matchedAskRule)
    const name = typeof rule.toolName === 'string' ? rule.toolName : toolName
    const text = typeof rule.ruleContent === 'string' && rule.ruleContent ? `${name}(${rule.ruleContent})` : name
    return `${head}, and a settings "ask" rule matched (${text}${typeof rule.source === 'string' && rule.source ? ` in ${rule.source}` : ''})`
  }
  const said = typeof cause?.decisionReason === 'string' ? cause.decisionReason.replace(/\s+/g, ' ').trim() : ''
  const reason = said.length > REASON_CHARS ? `${said.slice(0, REASON_CHARS)}…` : said
  if (reason && !benignAskReason(reason)) return `${head}, and approval was asked for: ${reason}`
  return `${head}, and approval was asked for (a settings rule, a hook or a check of Claude Code's own)`
}

export class ClaudeCards {
  readonly questions = new PendingCards<{ resolve: (r: unknown) => void; input: Record<string, unknown> } & Asker>()
  private readonly ids = new CardIds()
  constructor(private readonly host: CardsHost) {}

  async canUseTool(toolName: string, toolInput: Record<string, unknown>, options?: AskCause & { signal?: AbortSignal; agentID?: string }): Promise<PermissionResult> {
    if (toolName === 'AskUserQuestion') {
      const questions = parseQuestions(toolInput)
      if (questions.length === 0) return { behavior: 'allow' as const, updatedInput: toolInput }
      const requestId = this.ids.next('q')
      this.host.emit({ type: 'question_request', sessionId: this.host.sessionId, requestId, questions })
      return new Promise((resolve) => {
        this.questions.set(requestId, { resolve: resolve as (r: unknown) => void, input: toolInput, agentID: options?.agentID })
        this.releaseOnCancel(requestId, options?.signal)
      })
    }
    const plan = toolName === 'ExitPlanMode' && !options?.matchedAskRule && benignAskReason(options?.decisionReason)
    if (plan || (isCentraluToolName(toolName) && this.host.ownServer())) return { behavior: 'allow' as const, updatedInput: toolInput }
    return { behavior: 'deny' as const, message: askRefusal(toolName, options) }
  }

  answerQuestion(requestId: string, answers: QuestionAnswer[]): boolean {
    const open = this.questions.take(requestId)
    if (!open) return false
    const byQuestion = Object.fromEntries(answers.map((a) => [a.question, a.answers.join(', ')]))
    open.resolve({ behavior: 'allow', updatedInput: { ...open.input, answers: byQuestion } })
    this.host.emit({ type: 'question_resolved', sessionId: this.host.sessionId, requestId })
    return true
  }

  refuseMcpInput(request: { serverName: string; message: string }): { action: 'decline' } {
    this.host.emit(askRefused(this.host.sessionId, 'Claude Code', askedMcpInput(request.serverName), request))
    return { action: 'decline' }
  }

  private releaseOnCancel(requestId: string, signal: AbortSignal | undefined): void {
    if (!signal) return
    const release = () => {
      const thisCard = (_: unknown, id: string) => id === requestId
      this.releaseQuestions('Cancelled by Claude Code', thisCard)
    }
    if (signal.aborted) release()
    else signal.addEventListener('abort', release, { once: true })
  }

  turnOver(): void {
    const ofTurn = (card: Asker) => card.agentID === undefined
    this.releaseQuestions('The turn ended', ofTurn)
  }

  releaseQuestions(why: string, match?: (card: Asker, requestId: string) => boolean): void {
    this.questions.release((requestId, open) => {
      open.resolve({ behavior: 'deny', message: why })
      this.host.emit({ type: 'question_resolved', sessionId: this.host.sessionId, requestId })
    }, match)
  }
}
