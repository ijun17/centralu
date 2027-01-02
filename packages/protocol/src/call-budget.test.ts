import { describe, expect, it } from 'vitest'
import { AGENT_CHECK_STEP_MS, APP_CALL_TIMEOUT_MS, DEFAULT_CALL_BUDGET_MS, GIT_WRITE_TIMEOUT_MS, callBudgetMs, unsentBudgetMs } from './call-budget.js'

describe('callBudgetMs (#2170)', () => {
  it('gives a call that can revive a session or has a tool check a key 180 s, and an unlisted one 30 s', () => {
    expect(callBudgetMs('agents.resumeSession')).toBe(180_000)
    expect(callBudgetMs('projects.create')).toBe(180_000)
    expect(callBudgetMs('agents.signInWithKey')).toBe(180_000)
    expect(callBudgetMs('miniapps.tools')).toBe(180_000)
    expect(callBudgetMs('sessions.list')).toBe(DEFAULT_CALL_BUDGET_MS)
    expect(callBudgetMs('no.such.method')).toBe(30_000)
  })

  it('gives a git write a minute past the host’s bound, so the screen hears the host’s own timeout', () => {
    for (const m of ['git.stage', 'git.commit', 'git.checkout', 'git.push', 'agents.startForHub']) expect(callBudgetMs(m), m).toBe(GIT_WRITE_TIMEOUT_MS + 60_000)
    expect(GIT_WRITE_TIMEOUT_MS).toBe(10 * 60_000)
  })

  it('gives an answer and a Done on a mail 180 s, so a busy host is not reported as a mail not sent (#3164)', () => {
    expect(callBudgetMs('mail.answer')).toBe(180_000)
    expect(callBudgetMs('mail.done')).toBe(180_000)
    expect(callBudgetMs('mail.inbox')).toBe(DEFAULT_CALL_BUDGET_MS)
  })

  it('gives up an answer and a Done that could not be sent after 30 s, and leaves every other call its own time (#3164)', () => {
    expect(unsentBudgetMs('mail.answer')).toBe(DEFAULT_CALL_BUDGET_MS)
    expect(unsentBudgetMs('mail.done')).toBe(DEFAULT_CALL_BUDGET_MS)
    for (const method of ['agents.send', 'git.commit', 'mail.inbox']) expect(unsentBudgetMs(method), method).toBe(callBudgetMs(method))
  })

  it('gives the check of an agent its six steps and one more, and its removal the time a waking session takes (#3643)', () => {
    expect(callBudgetMs('ownAgents.check')).toBe(7 * AGENT_CHECK_STEP_MS)
    expect(callBudgetMs('ownAgents.remove')).toBe(180_000)
  })

  it('gives an app call a minute more than the host lets the app run', () => {
    expect(callBudgetMs('miniapps.invoke')).toBe(APP_CALL_TIMEOUT_MS + 60_000)
    expect(callBudgetMs('schedules.act')).toBe(APP_CALL_TIMEOUT_MS + 60_000)
  })
})
