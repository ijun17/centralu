import { describe, expect, it } from 'vitest'
import { startFailedOf, type WorktreeRefused } from '../sessions/start-facts.js'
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

  it("words a worktree Centralu refused from its fact, never the window's sentence", () => {
    const failed = (refused: WorktreeRefused) => START_TEXTS.couldNotStart({ step: 'worktree', cause: 'the window sentence', left: [], refused })
    expect(failed({ reason: 'bad_branch', branch: 'a..b' })).toBe('Could not start the session: its worktree could not be made: "a..b" is not a valid branch name.')
    expect(failed({ reason: 'no_base', base: 'gone' })).toBe('Could not start the session: its worktree could not be made: "gone" is not a branch in this repository.')
    expect(failed({ reason: 'branch_ahead', branch: 'pr/x', there: 'origin/pr/x', commits: null })).toBe(
      'Could not start the session: its worktree could not be made: the local "pr/x" has an unknown number of commit(s) that "origin/pr/x" does not, so it was not moved; push or remove them, or start on another branch.',
    )
    expect(failed({ reason: 'branch_in_session', branch: 'pr/x', path: '/w/1', session: 'fix' })).toBe(
      'Could not start the session: its worktree could not be made: "pr/x" is checked out at "/w/1" by the session "fix", which is not archived; archive it first, or start on another branch.',
    )
    expect(failed({ reason: 'branch_elsewhere', branch: 'pr/x', path: '/w/1' })).toBe(
      'Could not start the session: its worktree could not be made: "pr/x" is checked out at "/w/1", which is not the worktree of an archived session, so it was left alone; start on another branch, or the person removes it there.',
    )
    expect(failed({ reason: 'branch_in_archived', branch: 'pr/x', path: '/w/1', session: 'old', kept: { why: 'occupied', sessions: ['helper'] } })).toBe(
      'Could not start the session: its worktree could not be made: "pr/x" is checked out at "/w/1", the worktree of the archived session "old", which has "helper" working in it; nothing was removed: restore that session to keep its work, or start on another branch.',
    )
  })
})
