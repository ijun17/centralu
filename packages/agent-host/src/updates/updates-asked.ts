import type { SessionAppWiring, SessionCore } from '../sessions/port.js'
import { later } from '../kernel/later.js'
import type { CliNotUpdated } from './cli-hand-over.js'
import type { UpdateApplyBroker } from './update-apply.js'
import type { UpdateService } from './updates.js'

export type UpdatesAskedTexts = {
  updatesUnavailable: string
  applyUnavailable: string
  callerGone: string
  appAgentCannotApply: string
  applyStopped: string
  cliNotUpdated(notUpdated: CliNotUpdated): string
}

export type UpdatesAskedHost = Pick<SessionCore, 'meta'> & {
  readonly apps: Pick<SessionAppWiring, 'isAppAgentSession'>
  readonly updatesTexts: UpdatesAskedTexts
}

export class UpdatesAsked {
  constructor(private readonly host: UpdatesAskedHost) {}

  readonly updates = later<UpdateService>("the host's updates")
  readonly updateApply = later<UpdateApplyBroker>('the update apply broker')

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
    const outcome = await broker.apply(() => (signal?.aborted ? this.host.updatesTexts.applyStopped : null))
    if (!outcome.ok) return outcome
    console.error(`[updates] session ${sessionId} applied the installed update: a window is relaunching${outcome.version ? ` into ${outcome.version}` : ''}`)
    return { ok: true, relaunched: outcome.version ? { version: outcome.version } : {} }
  }
}
