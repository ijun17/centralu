import { expect, vi } from 'vitest'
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
    const pending = mgr().table.listSessions().find((s) => s.id === sessionId)?.pendingApproval
    const d = pending?.detail
    return d?.kind === 'other' && d.about === about ? { requestId: pending!.requestId, text: d.raw } : undefined
  }

  function run(orcId: string, command: C, args: Record<string, unknown> = {}) {
    return mgr().assistantSlot.runCentraluTool(orcId, 'centralu', { action: command, args })
  }

  /** Runs a command whose card the person answers with `decision`; the card's question, and the outcome as the notice says it */
  async function answered(orcId: string, command: C, args: Record<string, unknown>, decision: 'allow' | 'deny' | 'always', whileStanding?: () => Promise<void>) {
    const call = centraluOutcome(mgr(), orcId, { action: command, args })
    await eventually(() => !!card(orcId))
    const question = card(orcId)!.text
    await whileStanding?.()
    mgr().inputs.respondApproval(orcId, card(orcId)!.requestId, decision)
    return { question, r: await call }
  }

  return { card, run, answered }
}

/**
 * A centralu command as its caller ends up hearing it: its answer, or, when it raised a card, the outcome Centralu's
 * notice tells once the person answers (the call itself answers at once that it asked)
 */
export async function centraluOutcome(mgr: SessionManager, sessionId: string, input: { action: string; args?: Record<string, unknown> }) {
  const notice = vi.spyOn(mgr.mail.view, 'notice')
  try {
    const first = await mgr.assistantSlot.runCentraluTool(sessionId, 'centralu', input)
    if (!first.text.startsWith('Asked the person ')) return first
    // Every command that raises a card says in its own words what the card asks (design §13 W24), never the command's name
    expect(first.text).toMatch(/^Asked the person to .+ \(a card in their window\)\. You are told when they answer; end your turn\.$/)
    expect(first.text).not.toContain(`to allow ${input.action}`)
    const told = () => {
      for (const [id, t] of notice.mock.calls) {
        const end = id === sessionId && /^centralu\(action="([^"]+)"\) (ended|failed) after the person's card: /.exec(t)
        if (end && end[1] === input.action) return { text: t.slice(end[0].length), isError: end[2] === 'failed' }
      }
      return undefined
    }
    await eventually(() => told() !== undefined)
    return told()!
  } finally {
    notice.mockRestore()
  }
}

/** These are commands of the `centralu` tool, which only the Assistant's role is shown */
export function expectOnlyAssistantRuns(commands: readonly string[]) {
  for (const name of commands) expect(COMMAND_NAMES).toContain(name)
  expect(ROLES.assistant.tools.centralu).toBe('all')
  expect(ROLES.session.tools.centralu).toBeUndefined()
}
