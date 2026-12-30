import { describe, expect, it } from 'vitest'
import { effectOf } from './host-request-targets.js'

describe("an agent's project delete says what happens to the folder (#2874)", () => {
  it('says the folder stays, or that its computer is asked to move it to its Trash when the delete asks', () => {
    expect(effectOf('projects.delete', { projectId: 'p1' })).toMatch(/Its folder stays\. $/)
    expect(effectOf('projects.delete', { projectId: 'p1', deleteFiles: true })).toMatch(/asks the computer it is on to move its folder to its Trash; the folder stays if that computer cannot\. $/)
  })
})

describe("an agent's archiving says what goes with it, and what once the session is deleted from the archive (#3284, #3468)", () => {
  const FILE = "and the tool's own conversation file is deleted when the session is deleted from the archive for good, unless another session still needs it. "
  it.each([
    [{ worktree: 'delete' }, `The session moves to the session archive, and its worktree is deleted with everything in it, ${FILE}`],
    [{ worktree: 'keep' }, `The session moves to the session archive; its worktree stays, ${FILE}`],
    [{ deleteWorktree: false }, `The session moves to the session archive; its worktree stays, ${FILE}`],
    [{ deleteWorktree: true }, `The session moves to the session archive, and its worktree is deleted if nothing in it is unsaved, ${FILE}`],
    [{}, `The session moves to the session archive, and its worktree is deleted if nothing in it is unsaved, ${FILE}`],
  ])('its worktree with %j, and its conversation file', (chosen, text) => {
    expect(effectOf('agents.deleteSession', { sessionId: 's1', ...chosen, deleteExternal: true })).toBe(text)
  })
})
