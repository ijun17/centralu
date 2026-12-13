/** rebase_stack and topLevel on real repositories made here, a bare one standing for GitHub's (the harness: project-board-contribute.test-helpers.ts) */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { git, topLevel } from '../.centralu/apps/project-board/git.mjs'
import { SLOW } from './test-timing.js'
import { g, githubStandIn } from './git-fixture.test-helpers.js'
import { call, checkout, commit, ghCalls, leftovers, patchState, pr, root, runtime, stack, useBoardApp, writes } from './project-board-contribute.test-helpers.js'

useBoardApp()

describe('topLevel on a real repository', { timeout: 60_000 * SLOW }, () => {
  const bare = () => {
    const { origin, work } = githubStandIn(root, { plain: true })
    commit(work, 'a.txt', 'a\n', 'base')
    return { origin, work }
  }

  it('names the checkout the way the machine writes paths, not the way git does', async () => {
    const { work } = bare()
    expect(await topLevel(work)).toBe(work)
  })

  // #2283: Node answers ENOENT for a missing cwd too, and a session on another computer gave its own checkout's path
  it('says a folder is missing, not git, when it runs in a folder that is not on this computer', async () => {
    const elsewhere = join(root, 'on-another-computer')
    await expect(git(elsewhere, ['--version'])).rejects.toThrow(
      `${elsewhere} is not a folder on the computer this app runs on.`,
    )
    const path = process.env.PATH
    process.env.PATH = ''
    try {
      await expect(git(root, ['--version'])).rejects.toThrow('git was not found on this machine.')
    } finally {
      process.env.PATH = path
    }
  })
})

describe('git run for the board with nobody at a terminal', { timeout: 60_000 * SLOW }, () => {
  it('turns off credential prompts and the editor, and reads git in English, so nothing waits for a person and its messages match', async () => {
    const { work } = githubStandIn(root, { plain: true })
    const out = await git(work, ['-c', 'alias.seen=!echo "$GIT_TERMINAL_PROMPT|$GIT_EDITOR|$GIT_SEQUENCE_EDITOR|$LC_ALL|$LANG"', 'seen'])
    expect(out.trim()).toBe('0|true|true|C|C')
  })
})

describe('rebase_stack', { timeout: 60_000 * SLOW }, () => {
  it('reports a restack without pushing: the change and the tree are the tested ones, and the checkout is untouched', async () => {
    const s = stack()
    const before = checkout(s.work)
    runtime()
    const r = await call('rebase_stack', { pr: 2, path: s.work })
    expect(r.isError).toBe(false)
    expect(r.data.summary).toBe('#2 can be restacked onto main; nothing pushed yet. Call again with push: true to push it (only while up is still ' + s.u2.slice(0, 7) + ') and move its base to main.')
    expect(r.data.steps[0]).toMatch(new RegExp(`^Replayed 2 commits of #2 from ${s.l2.slice(0, 7)} \\(#1's last head\\) onto ${s.squash.slice(0, 7)} \\(#1's merge commit on main\\).*The change is the one tested\\.$`))
    expect(r.data.steps[1]).toBe(`The tree is the tested tree: CI's result for ${s.u2.slice(0, 7)} holds for ${r.data.head.slice(0, 7)}.`)
    expect(r.data).toMatchObject({ pushed: false, sameTree: true })
    expect(g(s.origin, 'rev-parse', 'refs/heads/up')).toBe(s.u2)
    expect(writes()).toEqual([])
    expect(checkout(s.work)).toEqual(before)
    expect(leftovers(s.work)).toEqual({ worktrees: 1, refs: '' })
  })

  it('pushes the restacked branch with a lease, onto the merge commit, carries its pre-pr status over, and moves the base', async () => {
    const s = stack()
    const before = checkout(s.work)
    // open_pr's status on the head it replaces (#1886): the same change, so it holds for the new head
    patchState((st) => (st.statuses = { [s.u2]: [{ state: 'success', context: 'pre-pr', description: 'tier:light; passed' }] }))
    runtime()
    const r = await call('rebase_stack', { pr: '#2', path: s.work, push: true })
    expect(r.isError).toBe(false)
    const head = g(s.origin, 'rev-parse', 'refs/heads/up')
    expect(head).toBe(r.data.head)
    expect(g(s.origin, 'rev-parse', `${head}~2`)).toBe(s.squash)
    expect(g(s.origin, 'rev-parse', `${head}^{tree}`)).toBe(g(s.origin, 'rev-parse', `${s.u2}^{tree}`))
    expect(g(s.origin, 'log', '--format=%s', `${s.squash}..${head}`)).toBe('up 2\nup 1')
    expect(r.data.summary).toBe(`#2 restacked onto main at ${head.slice(0, 7)}.`)
    expect(r.data.steps.slice(2)).toEqual([
      `Pushed ${head.slice(0, 7)} to up on origin, where it was ${s.u2.slice(0, 7)}.`,
      `Carried the pre-pr status of ${s.u2.slice(0, 7)} over to ${head.slice(0, 7)}: the same change.`,
      "Moved #2's base from low to main.",
    ])
    expect(writes()).toEqual([
      { args: ['api', '-X', 'POST', `repos/ijun17/centralu/statuses/${head}`, '--input', '-'], stdin: JSON.stringify({ state: 'success', context: 'pre-pr', description: 'tier:light; passed' }) },
      { args: ['api', '-X', 'PATCH', 'repos/ijun17/centralu/pulls/2', '--input', '-'], stdin: '{"base":"main"}' },
    ])
    expect(checkout(s.work)).toEqual(before)
    expect(leftovers(s.work)).toEqual({ worktrees: 1, refs: '' })
  })

  it('pushes the restacked branch when GitHub refuses the carried status, and says to run pre_pr on it', async () => {
    const s = stack()
    patchState((st) => {
      st.statuses = { [s.u2]: [{ state: 'success', context: 'pre-pr', description: 'tier:light; passed' }] }
      st.statusRefused = true
    })
    runtime()
    const r = await call('rebase_stack', { pr: '#2', path: s.work, push: true })
    expect(r.isError, r.text).toBe(false)
    const head = g(s.origin, 'rev-parse', 'refs/heads/up')
    expect(r.data.steps[3]).toMatch(new RegExp(`^The pre-pr status of ${s.u2.slice(0, 7)} was not carried over to ${head.slice(0, 7)}: .*Resource not accessible by integration.* Run pre_pr on it before queue_merge\\.$`))
    expect(r.data.steps.at(-1)).toBe("Moved #2's base from low to main.")
  })

  // #1066: a stack's lowers are drafts; restacked onto main with nothing based on it, a draft is its stack's top now
  it('says when the pull request it restacked is a draft nothing is based on any more, so CI runs once it is marked ready', async () => {
    const s = stack()
    patchState((st) => (st.prs['2']!.isDraft = true))
    runtime()
    const r = await call('rebase_stack', { pr: 2, path: s.work, push: true })
    expect(r.isError, r.text).toBe(false)
    // A head without the status has nothing to carry: the answer says what to run instead (#1886)
    expect(r.data.steps).toContain(`${s.u2.slice(0, 7)} had no pre-pr status to carry over to ${r.data.head.slice(0, 7)}: run pre_pr on it before queue_merge.`)
    expect(r.data.steps.at(-1)).toBe("#2 is a draft, and no open pull request is based on up: if it is its stack's top now, mark it ready for review (mark_ready, or gh pr ready 2) so CI runs on it.")
  })

  it('says nothing of a draft it restacked that is still a lower of another', async () => {
    const t = stack()
    runtime()
    patchState((st) => {
      st.prs['2']!.isDraft = true
      st.prs['3'] = pr(3, { headRefName: 'top', baseRefName: 'up' })
    })
    const again = await call('rebase_stack', { pr: 2, path: t.work, push: true })
    expect(again.data.steps.join(' ')).not.toContain('is a draft')
  })

  it('says when the tree differs from the tested one, and that the difference is only what main had', async () => {
    const s = stack({ mainMoves: 'other' })
    runtime()
    const r = await call('rebase_stack', { pr: 2, path: s.work })
    expect(r.isError).toBe(false)
    expect(r.data.sameTree).toBe(false)
    expect(r.data.steps[1]).toBe(
      `The tree is not the tested tree: it differs in 1 file (d.txt), exactly what main had at the merge that #1's last head did not. CI has to pass on ${r.data.head.slice(0, 7)} before it is merged.`,
    )
  })

  it('takes a change whose neighbouring lines main changed as the same change, and says the tree differs there', async () => {
    const s = stack({ mainMoves: 'near' })
    runtime()
    const r = await call('rebase_stack', { pr: 2, path: s.work })
    expect(r.isError).toBe(false)
    expect(r.data.steps[0]).toMatch(/The change is the one tested\.$/)
    expect(r.data.steps[1]).toMatch(/^The tree is not the tested tree: it differs in 1 file \(e\.txt\), exactly what main had at the merge that #1's last head did not\./)
  })

  /*
   * The 2026-10-05 mistake: the lower pull request changed after the upper one was cut from it, so
   * the commit to replay from was not in the upper branch any more. Replaying anyway would carry the
   * lower one's old commits along.
   */
  it('refuses a pull request built on an older version of the one under it, and pushes nothing', async () => {
    const s = stack({ stale: true })
    runtime()
    const r = await call('rebase_stack', { pr: 2, path: s.work, push: true })
    expect(r.isError).toBe(true)
    expect(r.text).toBe(
      `Not restacked: #2 (${s.u2.slice(0, 7)}) does not contain #1's last head ${s.l2.slice(0, 7)}: it was built on an older version of #1, which changed after. Replaying from here would carry #1's old commits along. Rebase up onto ${s.l2.slice(0, 7)} by hand first, or redo it on main.`,
    )
    expect(g(s.origin, 'rev-parse', 'refs/heads/up')).toBe(s.u2)
    expect(writes()).toEqual([])
  })

  it('refuses when replaying conflicts, aborts, and leaves no worktree behind', async () => {
    const s = stack({ mainMoves: 'conflict' })
    runtime()
    const r = await call('rebase_stack', { pr: 2, path: s.work, push: true })
    expect(r.isError).toBe(true)
    expect(r.text).toBe(`Not restacked: Replaying #2's 2 commits on #1's merge commit ${s.squash.slice(0, 7)} conflicts in c.txt. Nothing was pushed; resolve it by hand.`)
    expect(g(s.origin, 'rev-parse', 'refs/heads/up')).toBe(s.u2)
    expect(leftovers(s.work)).toEqual({ worktrees: 1, refs: '' })
  })

  it('refuses while the one under it is not merged, or when the branch moved after GitHub was read', async () => {
    const s = stack()
    runtime()
    patchState((st) => (st.prs['1']!.state = 'OPEN'))
    expect((await call('rebase_stack', { pr: 2, path: s.work })).text).toBe('Not restacked: #1 (low) is not merged yet (open); restack #2 after it is.')
    patchState((st) => {
      st.prs['1']!.state = 'MERGED'
      st.prs['2']!.headRefOid = s.u1
    })
    expect((await call('rebase_stack', { pr: 2, path: s.work })).text).toBe(
      `Not restacked: #2's branch up is at ${s.u2.slice(0, 7)} on origin, but GitHub reported ${s.u1.slice(0, 7)}: it moved while this ran. Call again.`,
    )
  })

  it("says a refused push moved on the remote even when git's error is not the first line it printed", async () => {
    const s = stack()
    runtime()
    // The remote prints a line of its own before git's "rejected" line (a hook's note, as a warning or a trace would be)
    const hook = join(s.origin, 'hooks', 'pre-receive')
    writeFileSync(hook, '#!/bin/sh\necho "a note from the remote before the refusal" >&2\nexit 1\n', { mode: 0o755 })
    const r = await call('rebase_stack', { pr: 2, path: s.work, push: true })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('Pushing up failed, so nothing changed')
    expect(r.text).toContain('It moved on the remote after it was read; call again.')
    expect(g(s.origin, 'rev-parse', 'refs/heads/up')).toBe(s.u2)
  })

  it('needs lower once GitHub moved the base itself, and then leaves the base alone', async () => {
    const s = stack()
    runtime()
    patchState((st) => (st.prs['2']!.baseRefName = 'main'))
    const lost = await call('rebase_stack', { pr: 2, path: s.work })
    expect(lost.text).toMatch(/^Not restacked: #2 is not stacked: its base main is not the branch of a pull request\. .* name that one with lower\.$/)
    const r = await call('rebase_stack', { pr: 2, lower: 1, path: s.work, push: true })
    expect(r.isError).toBe(false)
    expect(r.data.steps.at(-1)).toBe("#2's base is already main.")
    expect(writes()).toEqual([])
  })

  // #2283: the app runs on the hub, and a session a hub started on another computer gave its own checkout
  it('refuses a path that is not on the computer the app runs on, saying so, with nothing run', async () => {
    stack()
    const elsewhere = join(root, 'on-another-computer')
    const why = `The checkout ${elsewhere} is not a folder on the computer this app runs on. Leave path out to use this app's own checkout, which fetches what it reads (the pushed branches, main, the tags) from GitHub.`
    runtime()
    expect((await call('rebase_stack', { pr: 2, path: elsewhere, push: true })).text).toBe(`Not restacked: ${why}`)
    expect((await call('release_status', { path: elsewhere })).text).toBe(why)
    expect(ghCalls()).toEqual([])
  })

  it('refuses a checkout with no remote for the repository', async () => {
    const s = stack()
    g(s.work, 'remote', 'set-url', 'origin', 'https://github.com/someone/else.git')
    runtime()
    expect((await call('rebase_stack', { pr: 2, path: s.work })).text).toBe(`Not restacked: The checkout at ${s.work} has no remote for github.com/ijun17/centralu. Give path: a checkout of it.`)
  })
})

