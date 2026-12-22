import type { SessionAppWiring, SessionCore } from '../sessions/port.js'
import type { SessionCards } from '../sessions/cards/index.js'
import { CENTRALU_APPLY, CENTRALU_APPLY_QUESTION } from '@cc/protocol'
import { later } from '../kernel/later.js'
import type { CliNotUpdated } from './cli-hand-over.js'
import type { UpdateApplyBroker } from './update-apply.js'
import type { UpdateService } from './updates.js'

export type UpdatesAskedTexts = {
  updatesUnavailable: string
  applyUnavailable: string
  callerGone: string
  appAgentCannotApply: string
  applyAnswer(decision: 'deny' | null): string
  busyWhileAsked: string
  cliNotUpdated(notUpdated: CliNotUpdated): string
}

export type UpdatesAskedHost = Pick<SessionCore, 'meta'> & {
  readonly hostCards: Pick<SessionCards['hostCards'], 'askHost'>
  readonly apps: Pick<SessionAppWiring, 'isAppAgentSession'>
  readonly updatesTexts: UpdatesAskedTexts
}

export class UpdatesAsked {
  constructor(private readonly host: UpdatesAskedHost) {}

  readonly updates = later<UpdateService>("the host's updates")
  readonly updateApply = later<UpdateApplyBroker>('the update apply broker')
  readonly updateAtRest = later<(besidesSessionId: string) => boolean>('whether the host is at rest for an update')
  private uncardedFailedFor: string | null = null
  readonly updateApplyConsents = new Set<string>()

  async updateCentraluAsked(
    sessionId: string,
    action: 'check' | 'install' | 'apply',
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; error?: string; status?: import('@cc/protocol').UpdateStatus; relaunched?: { version?: string } }> {
    if (action === 'apply') return this.applyUpdateAsked(sessionId, signal)
    const updates = this.updates.peek()
    if (!updates) return { ok: false, error: this.host.updatesTexts.updatesUnavailable }
    return { ok: true, status: action === 'check' ? await updates.check(true) : await updates.apply() }
  }

  private async applyUpdateAsked(sessionId: string, signal?: AbortSignal): Promise<{ ok: boolean; error?: string; relaunched?: { version?: string } }> {
    const broker = this.updateApply.peek()
    if (!broker) return { ok: false, error: this.host.updatesTexts.applyUnavailable }
    const m = this.host.meta.get(sessionId)
    if (!m) return { ok: false, error: this.host.updatesTexts.callerGone }
    if (this.host.apps.isAppAgentSession(m)) return { ok: false, error: this.host.updatesTexts.appAgentCannotApply }
    let uncarded = false
    let wentUncarded = false
    const installed = this.updates.peek()?.current().latest ?? ''
    const outcome = await broker.apply(async () => {
      if (this.updateApplyConsents.has(sessionId)) return null
      if (this.uncardedFailedFor !== installed && this.updateAtRest.peek()?.(sessionId) === true) {
        uncarded = true
        return null
      }
      const decision = await this.host.hostCards.askHost(sessionId, { kind: 'other', raw: CENTRALU_APPLY_QUESTION, about: CENTRALU_APPLY }, signal, { action: 'updateApply' })
      if (decision === 'always') this.updateApplyConsents.add(sessionId)
      else if (decision !== 'allow') return this.host.updatesTexts.applyAnswer(decision === null ? null : 'deny')
      return null
    }, () => {
      if (!uncarded) return undefined
      if (this.updateAtRest.peek()?.(sessionId) !== true) return this.host.updatesTexts.busyWhileAsked
      wentUncarded = true
      return null
    })
    if (!outcome.ok) {
      if (wentUncarded) this.uncardedFailedFor = installed
      return { ok: false, error: outcome.error }
    }
    console.error(`[updates] session ${sessionId} applied the installed update: a window is relaunching${outcome.version ? ` into ${outcome.version}` : ''}`)
    return { ok: true, relaunched: outcome.version ? { version: outcome.version } : {} }
  }
}
