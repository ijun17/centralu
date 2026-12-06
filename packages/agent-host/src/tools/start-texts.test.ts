import { describe, expect, it } from 'vitest'
import { startFailedOf } from '../sessions/start-facts.js'
import { START_TEXTS } from './start-texts.js'

/** A start that made no session, told with its cause (W20), from the start's fact (`startFailedOf`) */
describe('a start that made no session', () => {
  it('names the step that failed, its cause, and what it left behind', () => {
    const left = [{ what: 'branch' as const, name: 'feat-x', cause: 'error: branch is checked out.' }]
    expect(START_TEXTS.couldNotStart({ step: 'worktree_setup', cause: 'npm ci exited with 1', left })).toBe(
      "Could not start the session: its worktree's setup failed: npm ci exited with 1. Left behind: the branch feat-x (error: branch is checked out).",
    )
  })

  it('reads the fact an error carries, and an error without one as the start failing with its own text', () => {
    const fact = { step: 'start', cause: 'claude: not found', left: [] }
    expect(startFailedOf(Object.assign(new Error('Could not start claude session: claude: not found'), { data: fact }))).toEqual(fact)
    expect(START_TEXTS.couldNotStart(startFailedOf(new Error('spawn EACCES')))).toBe('Could not start the session: spawn EACCES.')
    // Centralu leaving while it came up: a fact with no cause, never the host's sentence
    expect(START_TEXTS.couldNotStart({ step: 'quitting', cause: '', left: [] })).toBe('Could not start the session: Centralu is restarting or quitting; try again once it is back.')
  })
})
