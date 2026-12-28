import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { resolve } from 'node:path'
import type { ApprovalDecision, ApprovalScope, PermissionPreset, QuestionAnswer } from '@cc/protocol'
import { alwaysAllowKey } from '../always-allow.js'
import type { CreateSessionOpts, EventSink } from '../contract.js'
import { Grants, type GrantAnswer } from '../core/grants.js'
import { askedMcpInput, askRefused, CardIds, PendingCards } from '../session-kit.js'
import { newFile } from './new-file.js'
import { approvalDetail } from './normalize.js'
import { isCentraluToolName, parseQuestions } from './permissions.js'
import { asObj } from '../../kernel/json-value.js'

type Asker = { agentID: string | undefined }

type PendingApproval = { resolve: (r: { behavior: 'allow'; updatedInput: unknown } | { behavior: 'deny'; message: string }) => void; input: unknown } & Asker

export type CardsHost = {
  readonly sessionId: string
  readonly opts: CreateSessionOpts
  emit: EventSink
  ownServer(): boolean
}

const BENIGN_ASK_REASONS: readonly RegExp[] = [/^(the )?(current )?permission mode[^.]*(requires|needs)[^.]*(approval|permission)/i]

export const benignAskReason = (reason: string | undefined): boolean => reason === undefined || reason.trim() === '' || BENIGN_ASK_REASONS.some((re) => re.test(reason.trim()))

type AskCause = { matchedAskRule?: unknown; decisionReason?: string }

const REASON_CHARS = 400

export function autoRefusal(toolName: string, cause: AskCause | undefined): string {
  const head = `Permission to use ${toolName} was not granted: the auto preset does not ask`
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
  readonly pending = new PendingCards<PendingApproval>()
  private readonly grants = new Grants('deny')
  private readonly ids = new CardIds()
  constructor(private readonly host: CardsHost) {}

  async canUseTool(preset: PermissionPreset, toolName: string, toolInput: Record<string, unknown>, options?: { signal?: AbortSignal; agentID?: string; matchedAskRule?: unknown; decisionReason?: string }): Promise<PermissionResult> {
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
    if (plan) return { behavior: 'allow' as const, updatedInput: toolInput }
    const answer = this.grants.decide({
      ownTool: isCentraluToolName(toolName) && this.host.ownServer(),
      auto: preset === 'auto',
      alwaysAllowKey: () => alwaysAllowKey(approvalDetail(toolName, toolInput, this.host.opts.cwd)),
    })
    return this.answered(answer, toolName, toolInput, options)
  }

  private async answered(answer: GrantAnswer, toolName: string, toolInput: Record<string, unknown>, options: (AskCause & { signal?: AbortSignal; agentID?: string }) | undefined): Promise<PermissionResult> {
    const signal = options?.signal
    if (answer.grant === 'allow') return { behavior: 'allow' as const, updatedInput: toolInput }
    if (answer.grant === 'deny') return { behavior: 'deny' as const, message: autoRefusal(toolName, options) }
    const target = toolName === 'Write' && typeof toolInput.file_path === 'string' ? toolInput.file_path : ''
    const detail = approvalDetail(toolName, toolInput, this.host.opts.cwd, target ? await newFile(resolve(this.host.opts.cwd, target)) : undefined)
    const requestId = this.ids.next('req')
    this.host.emit({ type: 'approval_request', sessionId: this.host.sessionId, requestId, detail })
    return new Promise((resolve) => {
      this.pending.set(requestId, { resolve: resolve as PendingApproval['resolve'], input: toolInput, agentID: options?.agentID })
      this.releaseOnCancel(requestId, signal)
    })
  }

  respondApproval(requestId: string, decision: ApprovalDecision, scope?: ApprovalScope, matcher?: string): boolean {
    const p = this.pending.take(requestId)
    if (!p) return false
    if (decision === 'deny') {
      p.resolve({ behavior: 'deny', message: 'Denied by user' })
    } else {
      this.grants.answered(decision, matcher)
      p.resolve({ behavior: 'allow', updatedInput: p.input })
    }
    this.host.emit({ type: 'approval_resolved', sessionId: this.host.sessionId, requestId, decision })
    void scope
    return true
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
    this.host.emit(askRefused(this.host.sessionId, 'Claude Code', askedMcpInput(request.serverName), request.message))
    return { action: 'decline' }
  }

  applyRules(matchers: readonly string[]): void {
    this.grants.applyRules(matchers)
  }

  private releaseOnCancel(requestId: string, signal: AbortSignal | undefined): void {
    if (!signal) return
    const release = () => {
      const thisCard = (_: unknown, id: string) => id === requestId
      this.releaseApprovals('Cancelled by Claude Code', thisCard)
      this.releaseQuestions('Cancelled by Claude Code', thisCard)
    }
    if (signal.aborted) release()
    else signal.addEventListener('abort', release, { once: true })
  }

  turnOver(): void {
    const ofTurn = (card: Asker) => card.agentID === undefined
    this.releaseApprovals('The turn ended', ofTurn)
    this.releaseQuestions('The turn ended', ofTurn)
  }

  releaseApprovals(why: string, match?: (card: Asker, requestId: string) => boolean): void {
    this.pending.release((requestId, p) => {
      p.resolve({ behavior: 'deny', message: why })
      this.host.emit({ type: 'approval_resolved', sessionId: this.host.sessionId, requestId, decision: 'deny' })
    }, match)
  }

  releaseQuestions(why: string, match?: (card: Asker, requestId: string) => boolean): void {
    this.questions.release((requestId, open) => {
      open.resolve({ behavior: 'deny', message: why })
      this.host.emit({ type: 'question_resolved', sessionId: this.host.sessionId, requestId })
    }, match)
  }
}
