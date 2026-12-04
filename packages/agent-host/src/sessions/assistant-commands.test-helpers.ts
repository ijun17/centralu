import { expect } from 'vitest'
import { eventually } from '../../../../tooling/test-timing.js'
import type { SessionManager } from './manager.js'
import { COMMAND_NAMES } from '../tools/centralu-tool.js'
import { ROLES } from '../tools/roles.js'

/**
 * The calls the `*-commands.test.ts` files share: the Assistant runs a command through its `centralu` tool, the card it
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
    return mgr().runCentraluTool(orcId, 'centralu', { action: command, args })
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

/** These are commands of the `centralu` tool, which only the Assistant's role is shown */
export function expectOnlyAssistantRuns(commands: readonly string[]) {
  for (const name of commands) expect(COMMAND_NAMES).toContain(name)
  expect(ROLES.assistant.tools.centralu).toBe('all')
  expect(ROLES.session.tools.centralu).toBeUndefined()
}
