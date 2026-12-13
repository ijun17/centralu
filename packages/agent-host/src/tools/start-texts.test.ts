import { describe, expect, it } from 'vitest'
import { START_TEXTS } from './start-texts.js'

describe('a start that made no session', () => {
  it('names the step that failed, its cause, and what it left behind', () => {
    const left = [{ what: 'branch' as const, name: 'feat-x', cause: 'error: branch is checked out.' }]
    expect(START_TEXTS.couldNotStart({ step: 'worktree_setup', cause: 'npm ci exited with 1', left })).toBe(
      "Could not start the session: its worktree's setup failed: npm ci exited with 1. Left behind: the branch feat-x (error: branch is checked out).",
    )
  })

  it('words a start failing with its own text (`startFailedOf` of an error without a fact)', () => {
    expect(START_TEXTS.couldNotStart({ step: 'start', cause: 'spawn EACCES', left: [] })).toBe('Could not start the session: spawn EACCES.')
    expect(START_TEXTS.couldNotStart({ step: 'quitting', cause: '', left: [] })).toBe('Could not start the session: Centralu is restarting or quitting; try again once it is back.')
  })
})
