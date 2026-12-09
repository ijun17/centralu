import type { SessionAppWiring, SessionCore } from '../sessions/port.js'
import type { SessionCards } from '../sessions/cards/index.js'
import { CENTRALU_APPLY, CENTRALU_APPLY_QUESTION } from '@cc/protocol'
import { later } from '../kernel/later.js'
import type { UpdateApplyBroker } from './update-apply.js'
import type { UpdateService } from './updates.js'

/** The update commands' refusals an agent reads, which the MCP module words (`UPDATES_ASKED_TEXTS`, tools/seat-texts.ts) */
export type UpdatesAskedTexts = {
  updatesUnavailable: string
  applyUnavailable: string
  callerGone: string
  appAgentCannotApply: string
  applyAnswer(decision: 'deny' | null): string
  busyWhileAsked: string
}

/** What an agent's update_centralu reaches of the sessions (#428), built by the sessions module (sessions/module-hosts.ts), read when used */
export type UpdatesAskedHost = Pick<SessionCore, 'meta'> & {
  readonly hostCards: Pick<SessionCards['hostCards'], 'askHost'>
  readonly apps: Pick<SessionAppWiring, 'isAppAgentSession'>
  readonly updatesTexts: UpdatesAskedTexts
}

/**
 * An agent's update_centralu (#665): check and install through the same service the window calls, and apply through a
 * window's "Apply now", each behind the calling session's preset and the person's card, allowed for that session (#428).
 */
export class UpdatesAsked {
  constructor(private readonly host: UpdatesAskedHost) {}

  /** The host's updates, made by the updates' runtime after the sessions (updates/host-runtime.ts); unset on a host with none (tests) */
  readonly updates = later<UpdateService>("the host's updates")
  /** Asking a window to apply the installed update (#665); unset on a host with no windows to ask (tests) */
  readonly updateApply = later<UpdateApplyBroker>('the update apply broker')
  /**
   * Whether the person's Automatic updates are on and nothing but the asking session runs (#1509; the host's `updateAtRest`,
   * updates/host-runtime.ts). Unset on a host that cannot tell (tests): then every apply is carded
   */
  readonly updateAtRest = later<(besidesSessionId: string) => boolean>('whether the host is at rest for an update')
  /**
   * The installed version whose card-free relaunch failed (#1509): for it the card comes back, so an agent cannot retry a
   * relaunch that does not work in a loop with no one asked. Host-wide, as a failure is the host's, not one session's
   */
  private uncardedFailedFor: string | null = null
  /** Sessions whose "always" covers applying (#665), kept apart from check and install: a relaunch is the person's window */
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

  /**
   * `update_centralu` action "apply" (#665): a window relaunches into the installed build, as its "Apply now" does.
   *
   * By the caller's own preset, read now (`PRESET_ASKS.updateApply`): `auto` applies at once, `ask` raises a card in the
   * caller (after a window said it is ready, so "nothing installed" never asks); an agent an app started is refused. "Always" on the card covers applying for this session only, apart from check and install. The window
   * still makes every check its button makes (update-apply.ts), so an agent can only ask for what the person could click.
   *
   * No card either when the person's Automatic updates are on and nothing else runs (#1509, owner 2026-10-24): the window's own
   * auto-apply would relaunch at that moment, so the card guards nothing. Judged in the consent step and again right before
   * the relaunch; the window also waits out someone typing (`update_apply_go.unasked`).
   */
  private async applyUpdateAsked(sessionId: string, signal?: AbortSignal): Promise<{ ok: boolean; error?: string; relaunched?: { version?: string } }> {
    const broker = this.updateApply.peek()
    if (!broker) return { ok: false, error: this.host.updatesTexts.applyUnavailable }
    const m = this.host.meta.get(sessionId)
    if (!m) return { ok: false, error: this.host.updatesTexts.callerGone }
    if (this.host.apps.isAppAgentSession(m)) return { ok: false, error: this.host.updatesTexts.appAgentCannotApply }
    // Whether the consent went with no card because the host is at rest (#1509); judged again right before the relaunch
    let uncarded = false
    // Whether a go was sent with no card, and for which installed version
    let wentUncarded = false
    const installed = this.updates.peek()?.current().latest ?? ''
    const outcome = await broker.apply(async () => {
      if (this.updateApplyConsents.has(sessionId)) return null
      if (this.uncardedFailedFor !== installed && this.updateAtRest.peek()?.(sessionId) === true) {
        uncarded = true
        return null
      }
      // As `other` with its whole question as the text: a released window drops a detail it cannot parse (#665)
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
      // A relaunch sent with no card that did not happen: the next apply for this version asks the person
      if (wentUncarded) this.uncardedFailedFor = installed
      return { ok: false, error: outcome.error }
    }
    console.error(`[updates] session ${sessionId} applied the installed update: a window is relaunching${outcome.version ? ` into ${outcome.version}` : ''}`)
    return { ok: true, relaunched: outcome.version ? { version: outcome.version } : {} }
  }
}
