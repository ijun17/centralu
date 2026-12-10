/** The commit the next release is cut from, by main's own fully green push run (the harness: project-board-release.test-helpers.ts) */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  nextVersion,
  // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
} from '../.centralu/apps/project-board/versions.mjs'
import { SLOW } from './test-timing.js'
import { BRAND_PATH, BRAND_VERSION, NEXT, type Repo, type State, call, checkout, g, gh, ghWrites, patchState, published, remoteHas, repo, run, runtime, useReleaseApp } from './project-board-release.test-helpers.js'

useReleaseApp()

/*
 * No file carries the release version (#1501) and there is no bump. The next release is the next
 * prerelease after the newest tag, cut from the newest commit of main since it whose own push run is fully green;
 * the rehearsal is dispatched with the version as an input and counts only for that version (its run name), and the
 * tag is annotated with the notes, their only record.
 */
describe('the next release is cut from the newest fully green commit (#1501)', { timeout: 60_000 * SLOW }, () => {
  /** repo(): v<BRAND_VERSION> on `released`, then "feat(ui): one (#10)", then the tip "fix: two (#11)" */
  const one = (s: Repo) => g(s.work, 'rev-parse', `${s.tip}^`)
  const fullTier = (s: Repo, onOne: string, onTip: string) =>
    patchState((st) => {
      st.requiredContexts = ['build', 'full tier']
      st.fullTierBySha = { [one(s)]: onOne, [s.tip]: onTip }
      st.dispatchSha = one(s)
      st.registry = { centralu: s.released }
    })

  it('cuts the next prerelease from the newest fully green commit, rehearses it by version, and tags it annotated with the notes', async () => {
    const s = repo()
    const at = one(s)
    // The tip's own run passed only the quick tier; the commit before it ran the full tier
    fullTier(s, 'success', 'skipped')
    runtime()
    const before = checkout(s.work)

    const status = await call('release_status', { path: s.work })
    expect(status.isError, status.text).toBe(false)
    expect(status.data).toMatchObject({ phase: 'ready-to-tag', version: NEXT, tag: `v${NEXT}`, releaseCommit: at, behind: 1, notes: ['feat(ui): one (#10)'], after: ['fix: two (#11)'] })
    expect(status.data.summary).toContain(`the next release is ${NEXT} from ${at.slice(0, 7)}`)

    // A rehearsal on the same commit of another version is not one of this version
    patchState((st) => st.runs.push(run({ id: 60, head_sha: at, head_branch: `chore/release-${NEXT}`, display_title: 'rehearse 9.9.9' })))
    const early = await call('release', { step: 'tag', path: s.work, confirm: true })
    expect(early.isError).toBe(true)
    expect(early.data.problems.join(' ')).toContain('No rehearsal ran')
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}`)).toBeNull()

    const rehearse = await call('release', { step: 'rehearse', path: s.work, confirm: true })
    expect(rehearse.isError, rehearse.text).toBe(false)
    expect(gh.state<State>().dispatched).toEqual([{ ref: `chore/release-${NEXT}`, inputs: { dry_run: 'true', version: NEXT } }])
    expect(remoteHas(s.origin, `refs/heads/chore/release-${NEXT}`)).toBe(at)

    patchState((st) => Object.assign(st.runs.find((r) => r.id === 77)!, { status: 'completed', conclusion: 'success' }))
    const tag = await call('release', { step: 'tag', path: s.work, confirm: true })
    expect(tag.isError, tag.text).toBe(false)
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}^{commit}`)).toBe(at)
    expect(g(s.origin, 'cat-file', '-t', `refs/tags/v${NEXT}`)).toBe('tag')
    const message = g(s.origin, 'for-each-ref', '--format=%(contents)', `refs/tags/v${NEXT}`)
    expect(message).toContain(`Centralu ${NEXT}`)
    expect(message).toContain(`Merged since v${BRAND_VERSION}:`)
    expect(message).toContain('- feat(ui): one (#10)')
    expect(message).not.toContain('fix: two')
    // The branch made to rehearse on is gone; the person's checkout did not move
    expect(remoteHas(s.origin, `refs/heads/chore/release-${NEXT}`)).toBeNull()
    expect(checkout(s.work)).toEqual(before)
  })

  it('refuses while no commit since the newest tag has a fully green run of its own, and names a commit given that is not releasable', async () => {
    const s = repo()
    fullTier(s, 'skipped', 'skipped')
    patchState((st) => (st.ciBySha = { [s.tip]: 'pending' }))
    runtime()
    const status = await call('release_status', { path: s.work })
    expect(status.data.summary).toContain('Not releasable yet')
    expect(status.data.summary).toContain('has a fully green push run of its own yet')
    for (const step of ['rehearse', 'tag']) {
      const r = await call('release', { step, path: s.work, skipRehearsal: true, confirm: true })
      expect(r.isError, `${step}: ${r.text}`).toBe(true)
      expect(r.data.problems.join(' ')).toContain('has a fully green push run of its own yet')
    }
    const named = await call('release', { step: 'tag', path: s.work, commit: s.released, skipRehearsal: true, confirm: true })
    expect(named.data.problems.join(' ')).toContain(`is not a commit of main's history (first parents) after v${BRAND_VERSION}`)
    const quick = await call('release', { step: 'tag', path: s.work, commit: one(s), skipRehearsal: true, confirm: true })
    expect(quick.data.problems.join(' ')).toContain('did not run the full tier')
    const older = await call('release', { step: 'tag', path: s.work, version: BRAND_VERSION, skipRehearsal: true, confirm: true })
    expect(older.data.problems.join(' ')).toContain('tagged already')
    expect(ghWrites()).toEqual([])
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}`)).toBeNull()
  })

  it('follows the newest tag until its release run succeeded, then says nothing landed since', async () => {
    const s = repo()
    g(s.work, 'push', '-q', 'origin', `${s.tip}:refs/tags/v${NEXT}`)
    patchState((st) => st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'in_progress', conclusion: null })))
    runtime()
    expect((await call('release_status', { path: s.work })).data).toMatchObject({ phase: 'publishing', version: NEXT, releaseCommit: s.tip })
    patchState((st) => Object.assign(st.runs.find((r) => r.id === 61)!, { status: 'completed', conclusion: 'success' }))
    const done = await call('release_status', { path: s.work })
    expect(done.data.phase).toBe('released')
    expect(done.data.summary).toContain(`released as v${NEXT}`)
    expect(done.data.summary).toContain('nothing landed on main since')
  })

  it("approves only on the tagged commit's own CI: no bump PR's run stands for it", async () => {
    const s = repo()
    g(s.work, 'push', '-q', 'origin', `${s.tip}:refs/tags/v${NEXT}`)
    // A merged PR whose head has the tip's tree: its run does not stand for the tagged commit's own
    const prHead = g(s.work, 'commit-tree', g(s.work, 'rev-parse', `${s.tip}^{tree}`), '-p', one(s), '-m', 'pr head')
    g(s.work, 'push', '-q', 'origin', `${prHead}:refs/pull/900/head`)
    patchState((st) => {
      st.ci = 'pending'
      st.prCi = 'green'
      st.prs.push({ number: 900, state: 'MERGED', headRefName: `chore/release-${NEXT}`, baseRefName: 'main', headRefOid: prHead, mergeCommit: { oid: s.tip } })
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'waiting', conclusion: null }))
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: true, reviewers: [] }]
      st.jobs['61'] = [{ name: 'linux-x64', status: 'waiting', conclusion: null }]
    })
    runtime()
    const r = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(r.isError, r.text).toBe(true)
    expect(r.data.problems.join(' ')).toContain('must be green before npm-publish approval')
    expect(ghWrites()).toEqual([])
    patchState((st) => (st.ci = 'green'))
    const approved = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(approved.isError, approved.text).toBe(false)
    expect(approved.data.approved).toBe(true)
  })

  it('passes over a commit whose brand.ts still declares the version, read as the release guard reads it', async () => {
    // Right after the switch merges, the newest fully green commit can be one from before it: a tag there is refused by the
    // guard, and the number is spent on a tag that never publishes (#1501 review item 1)
    const s = repo({ switchAt: 'two' })
    fullTier(s, 'success', 'skipped')
    runtime()
    const status = await call('release_status', { path: s.work })
    expect(status.data.summary).toContain('Not releasable yet')
    expect(status.data.summary).toContain('1 of them still declaring the version')
    for (const step of ['rehearse', 'tag']) {
      const r = await call('release', { step, path: s.work, skipRehearsal: true, confirm: true })
      expect(r.isError, `${step}: ${r.text}`).toBe(true)
    }
    const named = await call('release', { step: 'tag', path: s.work, commit: one(s), skipRehearsal: true, confirm: true })
    expect(named.data.problems.join(' ')).toContain(`${one(s).slice(0, 7)} still declares ${BRAND_VERSION} in ${BRAND_PATH} (the brand scheme)`)
    expect(ghWrites()).toEqual([])
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}`)).toBeNull()
    // Once the switch's own commit has its full run, it is the release
    patchState((st) => (st.fullTierBySha = { [one(s)]: 'success', [s.tip]: 'success' }))
    const ready = await call('release_status', { path: s.work })
    expect(ready.data).toMatchObject({ phase: 'ready-to-tag', version: NEXT, releaseCommit: s.tip })
  })

  it('says no commit is under the tag scheme yet while every one since the newest tag declares the version', async () => {
    const s = repo({ switchAt: 'none' })
    fullTier(s, 'success', 'success')
    runtime()
    const r = await call('release', { step: 'tag', path: s.work, skipRehearsal: true, confirm: true })
    expect(r.isError).toBe(true)
    expect(r.data.problems.join(' ')).toContain(`No commit of main since v${BRAND_VERSION} is under the tag scheme yet`)
    expect(r.data.problems.join(' ')).toContain("would be refused by the release workflow's guard")
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}`)).toBeNull()
  })

  it('refuses to rehearse or tag the next version while the newest tag is still being released', async () => {
    // The guard refuses a newer tag until the previous version is on the registry (#1501 review item 4)
    const s = repo()
    fullTier(s, 'success', 'success')
    g(s.work, 'push', '-q', 'origin', `${one(s)}:refs/tags/v${NEXT}`)
    patchState((st) => {
      st.registry = {}
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: one(s), status: 'waiting', conclusion: null }))
    })
    runtime()
    expect((await call('release_status', { path: s.work })).data).toMatchObject({ version: NEXT, releaseCommit: one(s) })
    for (const step of ['rehearse', 'tag']) {
      const r = await call('release', { step, path: s.work, skipRehearsal: true, confirm: true })
      expect(r.isError, `${step}: ${r.text}`).toBe(true)
      expect(r.data.problems.join(' ')).toContain(`v${NEXT}, the newest release tag, is not released yet`)
    }
    expect(ghWrites()).toEqual([])
    // Its shim on the registry: released, and the next one goes ahead on the tip
    patchState((st) => (st.registry = { centralu: one(s) }))
    const next = await call('release', { step: 'tag', path: s.work, skipRehearsal: true })
    expect(next.isError, next.text).toBe(false)
    expect(next.data.lines.join(' ')).toContain(nextVersion(NEXT) as string)
  })
})

/*
 * Main's push run runs no job when a batch passed the full tier on its exact tree (#2625, .github/scripts/ci-changes.mjs): its
 * checks are all skipped, the full tier's too, so it is green without the full tier, and its `changes` check names the run
 * that stands for it. The release reads that run alone, by the same rules, and nothing else: not a batch that ran the quick
 * tier, not a tree one file apart, not a run of another repository.
 */
describe('a push run that ran no job: the full run its note names stands for it (#2625)', { timeout: 60_000 * SLOW }, () => {
  const TREE = 'e'.repeat(40)
  const BATCH = 'b'.repeat(40)
  const NOTE = 'Ran no job: run 5 on queue/batch-5 passed the full tier on this exact tree.'
  /** Every push run since the tag skipped; the tip's notes run 5 on BATCH, at `run.head_commit`, its full tier `fullTier` */
  const skippedOnMain = (s: Repo, { fullTier = 'success', run = {}, note = NOTE }: { fullTier?: string; run?: Record<string, unknown>; note?: string } = {}) =>
    patchState((st) => {
      st.requiredContexts = ['build', 'full tier']
      st.fullTierBySha = { [g(s.work, 'rev-parse', `${s.tip}^`)]: 'skipped', [s.tip]: 'skipped', [BATCH]: fullTier }
      st.ciRunOverrides = { [s.tip]: { head_commit: { tree_id: TREE } }, [BATCH]: { id: 5, event: 'workflow_dispatch', head_branch: 'queue/batch-5' } }
      st.sameTreeNote = { sha: s.tip, message: note }
      st.sameTreeRuns = [
        { id: 5, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', path: '.github/workflows/build.yml', head_repository: { full_name: 'ijun17/centralu' }, head_branch: 'queue/batch-5', head_sha: BATCH, head_commit: { tree_id: TREE }, html_url: 'https://github.com/ijun17/centralu/actions/runs/5', ...run },
      ]
      st.registry = { centralu: s.released }
    })
  const tagged = (s: Repo) => {
    g(s.work, 'push', '-q', 'origin', `${s.tip}:refs/tags/v${NEXT}`)
    patchState((st) => {
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'waiting', conclusion: null }))
      st.jobs['61'] = [{ name: 'linux-x64', status: 'waiting', conclusion: null }]
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: true, reviewers: [] }]
    })
  }

  it('cuts the release from the commit whose tree the named batch passed in the full tier, and names that run', async () => {
    const s = repo()
    skippedOnMain(s)
    runtime()
    const status = await call('release_status', { path: s.work })
    expect(status.isError, status.text).toBe(false)
    expect(status.data).toMatchObject({ releaseCommit: s.tip, behind: 0 })
    expect(status.data.lines.join(' ')).toContain(`ran no job, as run 5 on queue/batch-5 at ${BATCH.slice(0, 7)} passed the full tier on the same tree`)
  })

  // Main's first skipped push run, 46232436498: its matrix jobs reported unfilled names, and the release read it as pending
  const REQUIRED = ['changes', 'verify', 'verify (vitest 1/3)', 'e2e (chromium 1/4)', 'full tier']
  type Check = { name: string; status: string; conclusion: string | null }
  const SKIPPED = JSON.parse(readFileSync(new URL('./fixtures/skipped-push-run-checks.json', import.meta.url), 'utf8')) as Check[]
  /** The tip's push run reports `checks`, as GitHub listed run 46232436498's; the batch every required check, passed */
  const asGitHubListed = (s: Repo, checks: Check[] = SKIPPED) =>
    patchState((st) => {
      st.requiredContexts = REQUIRED
      st.checksBySha = { [s.tip]: checks, [BATCH]: REQUIRED.map((name) => ({ name, status: 'completed', conclusion: 'success' })) }
    })
  const one = (name: string, change: Partial<Check>) => SKIPPED.map((k) => (k.name === name ? { ...k, ...change } : k))

  it.each([
    ['its changes check failed', one('changes', { conclusion: 'failure' }), {}],
    ['a job was cancelled', one('verify', { conclusion: 'cancelled' }), {}],
    ['a check is still running', one('verify', { status: 'in_progress', conclusion: null }), {}],
    ['the run has not finished', SKIPPED, { status: 'in_progress', conclusion: null }],
  ])('reads a push run that ran no job as GitHub reports it, its matrix checks never reported; not once %s', async (_, checks, runState) => {
    const s = repo()
    skippedOnMain(s)
    asGitHubListed(s)
    runtime()
    const status = await call('release_status', { path: s.work })
    expect(status.data).toMatchObject({ releaseCommit: s.tip, behind: 0 })
    expect(status.data.lines.join(' ')).toContain('as run 5 on queue/batch-5')
    asGitHubListed(s, checks)
    patchState((st) => (st.ciRunOverrides![s.tip] = { ...st.ciRunOverrides![s.tip], ...runState }))
    const named = await call('release', { step: 'tag', path: s.work, commit: s.tip, skipRehearsal: true, confirm: true })
    expect(named.data.problems.join(' ')).toContain('is not fully green')
    expect(named.data.problems.join(' ')).not.toContain('as run 5')
    expect(ghWrites()).toEqual([])
  })

  it.each([
    ['a batch that passed the quick tier only', { fullTier: 'skipped' }],
    ['a batch whose tree is one file apart', { run: { head_commit: { tree_id: 'f'.repeat(40) } } }],
    ['a run of another repository', { run: { head_repository: { full_name: 'someone/fork' } } }],
    ['a run that failed on a later attempt', { run: { conclusion: 'failure', run_attempt: 2 } }],
    ['a note that names no run', { note: 'The quick tier: a pull request.' }],
  ])('refuses %s', async (_, batch) => {
    const s = repo()
    skippedOnMain(s)
    runtime()
    // The named run stands for the commit, until one thing about it is not so
    expect((await call('release_status', { path: s.work })).data.lines.join(' ')).toContain('as run 5 on queue/batch-5')
    skippedOnMain(s, batch)
    const status = await call('release_status', { path: s.work })
    expect(status.data.summary).toContain('has a fully green push run of its own yet')
    const named = await call('release', { step: 'tag', path: s.work, commit: s.tip, skipRehearsal: true, confirm: true })
    expect(named.data.problems.join(' ')).toContain('did not run the full tier')
    expect(ghWrites()).toEqual([])
  })

  it('approves a release on a skipped commit only through the run that passed its tree', async () => {
    const s = repo()
    skippedOnMain(s, { run: { head_commit: { tree_id: 'f'.repeat(40) } } })
    tagged(s)
    published(s.tip)
    runtime()
    // Green, but nothing ran: approve asks for the full tier too
    const refused = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(refused.isError, refused.text).toBe(true)
    expect(refused.data.problems.join(' ')).toContain('must be green before npm-publish approval: its run did not run the full tier')
    expect(ghWrites()).toEqual([])
    patchState((st) => (st.sameTreeRuns![0]!.head_commit = { tree_id: TREE }))
    const approved = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(approved.isError, approved.text).toBe(false)
    expect(approved.data.approved).toBe(true)
    expect(approved.data.lines.join(' ')).toContain('as run 5 on queue/batch-5')
  })
})
