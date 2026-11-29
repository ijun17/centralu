import { expect } from 'vitest'
import { eventually } from '../../../../tooling/test-timing.js'
import type { SessionManager } from './manager.js'
import { commandsFor, seatAllows, RARE_TIERS } from './centralu-tools.js'
import { SEATS } from './tool-profiles.js'

/**
 * The calls the `*-commands.test.ts` files share: the Assistant runs a command through `centralu_run`, the card it
 * raises (the one whose `about` is given) stands in its session until the person answers
 */
export function commandRig<C extends string>(mgr: () => SessionManager, about: string) {
  /** The card standing in a session, if one is */
  function card(sessionId: string) {
    const pending = mgr().listSessions().find((s) => s.id === sessionId)?.pendingApproval
    const d = pending?.detail
    return d?.kind === 'other' && d.about === about ? { requestId: pending!.requestId, text: d.raw } : undefined
  }

  function run(orcId: string, command: C, args: Record<string, unknown> = {}) {
    return mgr().runCentraluTool(orcId, 'centralu_run', { command, args })
  }

  /** Runs a command whose card the person answers with `decision`; the card's question and the answer */
  async function answered(orcId: string, command: C, args: Record<string, unknown>, decision: 'allow' | 'deny' | 'always', whileStanding?: () => Promise<void>) {
    const call = run(orcId, command, args)
    await eventually(() => !!card(orcId))
    const question = card(orcId)!.text
    await whileStanding?.()
    mgr().inputs.respondApproval(orcId, card(orcId)!.requestId, decision)
    return { question, r: await call }
  }

  return { card, run, answered }
}

/** Only the Assistant runs these, as rare commands in the default tier; no other seat in any tier */
export function expectOnlyAssistantRuns(commands: readonly string[]) {
  for (const name of commands) {
    expect(commandsFor(SEATS.assistant, 'commands')).toContain(name)
    for (const tier of RARE_TIERS) {
      for (const seat of ['coordinator', 'builder', 'worker'] as const) {
        expect(seatAllows(SEATS[seat], name, tier), `${seat} ${tier} ${name}`).toBe(false)
      }
    }
  }
}
