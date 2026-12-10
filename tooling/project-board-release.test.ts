/**
 * The project board's release tool (#386 step 3): docs/releasing.md as `release_status` and `release` (rehearse, tag,
 * approve). First the version rules (versions.mjs); then the app, its checks, rehearsal and tag (the harness:
 * project-board-release.test-helpers.ts). Approving with wait and the shim's gate are in project-board-release-approve.test.ts,
 * the commit a release is cut from in project-board-release-green.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  declaredVersion,
  nextVersion,
  parseVersion,
  pathMatches,
  releaseNotes,
  sourceScheme,
  // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
} from '../.centralu/apps/project-board/versions.mjs'
import { SLOW } from './test-timing.js'
import { BRAND_VERSION, NEXT, RELEASE, REPO_ROOT, type Repo, type State, call, checkout, commitAll, g, gh, ghWrites, patchState, published, ref, releasedBefore, remoteHas, repo, run, runtime, useReleaseApp, write } from './project-board-release.test-helpers.js'

useReleaseApp()

describe('the version rules', () => {
  it('counts up the prerelease', () => {
    expect(nextVersion('2.3.0-beta.16')).toBe('2.3.0-beta.17')
    expect(nextVersion('0.1.0-beta.9')).toBe('0.1.0-beta.10')
    expect(nextVersion('1.0.0-rc.1.2')).toBe('1.0.0-rc.1.3')
    expect(() => nextVersion('1.0.0')).toThrow(/no prerelease part to count up/)
    expect(() => nextVersion('1.0')).toThrow(/is not a version/)
  })

  it('orders versions as semver does, prereleases before their release and numbers by value', () => {
    expect(compareVersions('0.1.0-beta.9', '0.1.0-beta.10')).toBeLessThan(0)
    expect(compareVersions('2.3.0-beta.16', '2.3.0')).toBeLessThan(0)
    expect(compareVersions('0.1.0-beta', '0.1.0-beta.1')).toBeLessThan(0)
    expect(compareVersions('0.1.0-alpha.3', '0.1.0-beta.1')).toBeLessThan(0)
    expect(compareVersions('0.2.0', '0.1.9')).toBeGreaterThan(0)
    expect(compareVersions('2.3.0-beta.16', '2.3.0-beta.16')).toBe(0)
  })

  // The board and the workflow's guard read versions with this one parser (the guard's own copy took no leading zero)
  it('takes no version with a leading zero in a numeric prerelease id, or a build suffix', () => {
    for (const v of ['1.0.0-beta.01', '1.0.0-01', '1.0.0+build', '01.0.0']) expect(parseVersion(v), v).toBeNull()
    expect(parseVersion('1.0.0-beta.1a')).toMatchObject({ pre: ['beta', '1a'] })
    expect(parseVersion('1.0.0-0.x')).toMatchObject({ pre: ['0', 'x'] })
  })

  it.each([['docs/releasing.md', 'The steps by hand:']])('keeps the release guide lead-in attached to step one in %s', (path, lead) => {
    expect(readFileSync(join(REPO_ROOT, path), 'utf8')).toContain(`${lead}\n\n1. `)
  })

  it('names files with * inside a folder and ** across folders', () => {
    expect(pathMatches('packaging/npm/*/package.json', 'packaging/npm/host-linux-x64/package.json')).toBe(true)
    expect(pathMatches('packaging/npm/*/package.json', 'packaging/npm/a/b/package.json')).toBe(false)
    expect(pathMatches('**/x.json', 'a/b/x.json')).toBe(true)
    expect(pathMatches('**/x.json', 'x.json')).toBe(true)
    expect(pathMatches('a.json', 'b/a.json')).toBe(false)
  })

  it('drafts the notes from what merged, without the release commits', () => {
    expect(releaseNotes(['feat(ui): one (#10)', 'chore(release): 2.3.0-beta.16 (#541)', '', 'fix: two (#11)'])).toEqual(['feat(ui): one (#10)', 'fix: two (#11)'])
  })

  it('reads this repository as the tag scheme: no declaration in brand.ts (#1501)', () => {
    const own = readFileSync(join(REPO_ROOT, RELEASE.source.path), 'utf8')
    expect(declaredVersion(own, RELEASE.source.pattern)).toBeNull()
    expect(sourceScheme(own, RELEASE.source)).toEqual({ scheme: 'tag' })
    expect(declaredVersion(`export const APP_VERSION = '${BRAND_VERSION}'\n`, RELEASE.source.pattern)).toBe(BRAND_VERSION)
  })
})

describe('release', { timeout: 60_000 * SLOW }, () => {
  it('ignores newer passing release checks with the same name as failing CI', async () => {
    const s = repo()
    releasedBefore(s)
    patchState((st) => {
      st.collidingReleaseChecks = true
      st.ci = 'failing'
    })
    runtime()
    const reason = 'has a fully green push run of its own yet'
    for (const step of ['rehearse', 'tag']) {
      const r = await call('release', { step, path: s.work, skipRehearsal: true, confirm: true })
      expect(r.isError, r.text).toBe(true)
      expect(r.data.problems.join(' ')).toContain(reason)
    }
    const status = await call('release_status', { path: s.work })
    expect(status.data.summary).toContain(reason)
    expect(ghWrites()).toEqual([])
  })

  it('refuses checks from another app even when their suite id and name match CI', async () => {
    const s = repo()
    patchState((st) => { st.ci = 'green'; st.ciApp = 'another-app' })
    runtime()
    const r = await call('release', { step: 'tag', path: s.work, skipRehearsal: true, confirm: true })
    expect(r.isError, r.text).toBe(true)
    expect(ghWrites()).toEqual([])
  })

  it.each(['failing'] as const)('blocks every publication approval while main CI is %s despite green release checks', async (ci) => {
    const s = repo()
    g(s.work, 'push', '-q', 'origin', `${s.tip}:refs/tags/v${NEXT}`)
    patchState((st) => {
      st.ci = ci
      st.collidingReleaseChecks = true
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'waiting', conclusion: null }))
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: true, reviewers: [] }]
    })
    runtime()
    for (const job of ['linux-x64', 'centralu (shim)']) {
      patchState((st) => { st.jobs['61'] = [{ name: job, status: 'waiting', conclusion: null }] })
      for (const confirm of [false, true]) {
        const r = await call('release', { step: 'approve', path: s.work, confirm })
        expect(r.isError, r.text).toBe(true)
        expect(r.data.problems.join(' ')).toContain('must be green before npm-publish approval')
      }
    }
    const status = await call('release_status', { path: s.work })
    expect(status.data.summary).toContain('Wait for green CI')
    expect(status.data.summary).toContain('PR evidence cannot authorize publication')
    expect(status.data.lines.join(' ')).toContain(`The tagged commit's own CI at ${s.tip.slice(0, 7)}: ${ci}.`)
    expect(ghWrites()).toEqual([])
    patchState((st) => { st.ci = 'green' })
    published(s.tip)
    const approved = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(approved.isError, approved.text).toBe(false)
    expect(approved.data.approved).toBe(true)
    expect(ghWrites()).toHaveLength(1)
    // Every call rechecks CI, including the shim's later approval.
    patchState((st) => { st.ci = 'failing' })
    const again = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(again.isError, again.text).toBe(true)
    expect(ghWrites()).toHaveLength(1)
  })

  it('does not let a newer green main authorize a tag whose own main CI failed', async () => {
    const s = repo()
    const tagged = s.tip
    g(s.work, 'push', '-q', 'origin', `${tagged}:refs/tags/v${NEXT}`)
    g(s.work, 'commit', '--allow-empty', '-q', '-m', 'docs: later change')
    g(s.work, 'push', '-q', 'origin', 'main')
    patchState((st) => {
      st.ci = 'green'
      st.ciBySha = { [tagged]: 'failing' }
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: tagged, status: 'waiting', conclusion: null }))
      st.jobs['61'] = [{ name: 'linux-x64', status: 'waiting', conclusion: null }]
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: true, reviewers: [] }]
    })
    runtime()
    const r = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(r.isError, r.text).toBe(true)
    expect(r.data.problems.join(' ')).toContain("The tagged commit's own CI")
    const status = await call('release_status', { path: s.work })
    expect(status.data.summary).toContain("The tagged commit's own CI")
    expect(ghWrites()).toEqual([])
  })

  it.each(['event', 'branch'])('rejects a CI suite with the wrong %s even when its jobs pass', async (field) => {
    const s = repo()
    releasedBefore(s)
    runtime()
    expect((await call('release', { step: 'rehearse', path: s.work })).isError).toBe(false)
    const wrong = field === 'event' ? { event: 'workflow_dispatch' } : { head_branch: 'another-branch' }
    patchState((st) => { st.ciRunOverrides = { [s.tip]: wrong, [g(s.work, 'rev-parse', `${s.tip}^`)]: wrong } })
    const r = await call('release', { step: 'rehearse', path: s.work, confirm: true })
    expect(r.isError, r.text).toBe(true)
    expect(ghWrites()).toEqual([])
  })

  it('ci_status main ignores newer passing release checks with colliding build names', async () => {
    repo()
    patchState((st) => { st.ci = 'failing'; st.collidingReleaseChecks = true })
    runtime()
    const r = await call('ci_status', { ref: 'main' })
    expect(r.data.verdict, r.text).toBe('failing')
    expect(r.data.checks.join(' ')).toContain('build: failed')
    expect(ghWrites()).toEqual([])
  })

  it('approves platforms and then the shim from the tag even after an unrelated red merge', async () => {
    const s = repo()
    const tagged = s.tip
    g(s.work, 'push', '-q', 'origin', `${tagged}:refs/tags/v${NEXT}`)
    patchState((st) => {
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: tagged, status: 'waiting', conclusion: null }))
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: true, reviewers: [] }]
      st.jobs['61'] = [{ name: 'linux-x64', status: 'waiting', conclusion: null }]
    })
    runtime()
    expect((await call('release', { step: 'approve', path: s.work, confirm: true })).data.approved).toBe(true)
    g(s.work, 'commit', '--allow-empty', '-q', '-m', 'fix: unrelated merge')
    g(s.work, 'push', '-q', 'origin', 'main')
    patchState((st) => {
      st.ci = 'failing'
      st.ciBySha = { [tagged]: 'green' }
      st.jobs['61'] = [{ name: 'centralu (shim)', status: 'waiting', conclusion: null }]
    })
    published(tagged)
    const shim = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(shim.data.approved, shim.text).toBe(true)
    expect(ghWrites()).toHaveLength(2)
    const status = await call('release_status', { path: s.work })
    expect(status.data.summary).toContain('Approve with release step approve')
    expect(status.data.lines.join(' ')).toContain(`The tagged commit's own CI at ${tagged.slice(0, 7)}: green.`)
  })

  it('explains a cancelled tagged build with its rerun command and accepts the successful new attempt', async () => {
    const s = repo()
    const tagged = s.tip
    g(s.work, 'push', '-q', 'origin', `${tagged}:refs/tags/v${NEXT}`)
    g(s.work, 'commit', '--allow-empty', '-q', '-m', 'fix: newer push cancels older build')
    g(s.work, 'push', '-q', 'origin', 'main')
    patchState((st) => {
      st.ciBySha = { [tagged]: 'cancelled' }
      st.ciRunOverrides = { [tagged]: { id: 42, status: 'completed', conclusion: 'cancelled', run_attempt: 1 } }
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: tagged, status: 'waiting', conclusion: null }))
      st.jobs['61'] = [{ name: 'linux-x64', status: 'waiting', conclusion: null }]
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: true, reviewers: [] }]
    })
    runtime()
    const recovery = `The build for ${tagged} was cancelled by a newer push; re-run it: gh run rerun 42`
    const blocked = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(blocked.isError).toBe(true)
    expect(blocked.data.problems.join(' ')).toContain(recovery)
    expect((await call('release_status', { path: s.work })).data.summary).toContain(recovery)
    expect(ghWrites()).toEqual([])
    patchState((st) => {
      st.ciBySha = { [tagged]: 'green' }
      st.ciRunOverrides![tagged] = { id: 42, status: 'completed', conclusion: 'success', run_attempt: 2 }
      st.staleAttempt = true
    })
    const approved = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(approved.data.approved, approved.text).toBe(true)
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}`)).toBe(tagged)
    expect(ghWrites()).toHaveLength(1)
  })

  it('passes check, with the status open to the screen and the steps to agents', async () => {
    const r = await runtime().check(ref)
    expect(r.text.split('\n').filter((l) => l.startsWith('- problem'))).toEqual([])
    expect(r.text).toContain('release_status — reads, model+app')
    expect(r.text).toContain('release — changes, model')
  })

  // A tag is pushed by commit from GitHub's history (#1350), so where the checkout is does not matter to it
  it.each([
    ['another branch', (w: string) => g(w, 'switch', '-q', '-c', 'topic')],
    ['a checkout behind GitHub', (w: string) => g(w, 'reset', '-q', '--hard', 'HEAD~1')],
    ['local commits GitHub lacks', (w: string) => (write(w, 'c.txt', 'c\n'), commitAll(w, 'local'))],
  ])('tags what GitHub has from %s', async (_, spoil) => {
    const s = repo()
    releasedBefore(s)
    spoil(s.work)
    runtime()
    const r = await call('release', { step: 'tag', path: s.work, confirm: true, skipRehearsal: true })
    expect(r.isError, r.text).toBe(false)
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}^{commit}`)).toBe(s.tip)
  })

  it('refuses every step for an account without maintain or admin, before reading anything else', async () => {
    const s = repo()
    patchState((st) => (st.permissions = { push: true }))
    runtime()
    for (const step of ['rehearse', 'tag', 'approve']) {
      const r = await call('release', { step, path: s.work, confirm: true })
      expect(r.data.problems, step).toEqual([
        "The GitHub account gh is logged in as has no maintain or admin permission on this repository, and releasing is the maintainer's act (#386). Nothing was changed.",
      ])
    }
    expect(ghWrites()).toEqual([])
  })

  it('rehearses on main with the dry-run input and the version, and does not start a second rehearsal', async () => {
    const s = repo()
    releasedBefore(s)
    runtime()
    const plan = await call('release', { step: 'rehearse', path: s.work })
    expect(plan.data.summary).toBe(
      `Ready to rehearse ${NEXT} on main at ${s.tip.slice(0, 7)} (release.yml with dry_run=true, version=${NEXT}; builds and packs, publishes nothing, asks no approval). Call again with confirm: true to start it.`,
    )
    expect(ghWrites()).toEqual([])
    const r = await call('release', { step: 'rehearse', path: s.work, confirm: true })
    expect(r.data.summary).toBe(`Started the rehearsal of ${NEXT} on ${s.tip.slice(0, 7)}: https://github.com/ijun17/centralu/actions/runs/77. Tag once it succeeds.`)
    expect(ghWrites()).toEqual([{ args: ['api', '-X', 'POST', 'repos/ijun17/centralu/actions/workflows/release.yml/dispatches', '--input', '-'], stdin: JSON.stringify({ ref: 'main', inputs: { dry_run: 'true', version: NEXT } }) }])
    const again = await call('release', { step: 'rehearse', path: s.work, confirm: true })
    expect(again.data.summary).toBe(`A rehearsal on ${s.tip.slice(0, 7)} queued: https://github.com/ijun17/centralu/actions/runs/77; not starting another.`)
    expect(ghWrites()).toHaveLength(1)
  })

  it('refuses to tag without a successful rehearsal on the commit, unless told to skip it', async () => {
    const s = repo()
    releasedBefore(s)
    runtime()
    const none = await call('release', { step: 'tag', path: s.work, confirm: true })
    expect(none.data.problems).toEqual([`No rehearsal ran on ${s.tip.slice(0, 7)} or on its rehearsal branch at the same tree: rehearse first (release step rehearse), or pass skipRehearsal: true to tag without one.`])
    patchState((st) => st.runs.push(run({ head_sha: s.tip, conclusion: 'failure', display_title: `rehearse ${NEXT}` })))
    const failed = await call('release', { step: 'tag', path: s.work, confirm: true })
    expect(failed.data.problems).toEqual([`The rehearsal on ${s.tip.slice(0, 7)} ended failure (https://github.com/ijun17/centralu/actions/runs/50); fix that first, or pass skipRehearsal: true.`])
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}`)).toBeNull()
    const skipped = await call('release', { step: 'tag', path: s.work, skipRehearsal: true })
    expect(skipped.isError).toBe(false)
    expect(skipped.data.lines).toContain('Rehearsal: skipped (skipRehearsal: true).')
  })

  it('tags main after a rehearsal, pushes only the tag, and answers the release run', async () => {
    const s = repo()
    const before = checkout(s.work)
    releasedBefore(s)
    patchState((st) => {
      st.runs.push(run({ head_sha: s.tip, display_title: `rehearse ${NEXT}` }))
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'waiting', conclusion: null, html_url: 'https://github.com/ijun17/centralu/actions/runs/61' }))
    })
    runtime()
    const plan = await call('release', { step: 'tag', path: s.work, version: `v${NEXT}` })
    expect(plan.data.summary).toBe(`Ready to tag v${NEXT} on ${s.tip.slice(0, 7)}; nothing pushed yet. The tag is the release: the workflow publishes after approval on npm-publish. Call again with confirm: true to push it.`)
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}`)).toBeNull()
    const r = await call('release', { step: 'tag', path: s.work, confirm: true })
    expect(r.isError).toBe(false)
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}^{commit}`)).toBe(s.tip)
    expect(r.data.summary).toBe(
      `Tagged v${NEXT} on ${s.tip.slice(0, 7)}. The release run: https://github.com/ijun17/centralu/actions/runs/61. It waits for approval on npm-publish: the platform jobs first, then the shim. Next: release step approve, or approve on GitHub.`,
    )
    // Pushed by commit: no tag or branch made in the checkout
    expect(checkout(s.work)).toEqual(before)
    expect(ghWrites()).toEqual([])
    const twice = await call('release', { step: 'tag', path: s.work, confirm: true, skipRehearsal: true })
    expect(twice.data.problems).toEqual([`Nothing landed on main since v${NEXT}; there is nothing to release.`])
  })

  /** n more changes merged after the release commit: answers main's new head (GitHub's main moves with it) */
  function landMore(s: Repo, n = 2) {
    for (let i = 1; i <= n; i++) {
      write(s.work, `later-${i}.txt`, `${i}\n`)
      s.tip = commitAll(s.work, `fix: later ${i} (#${20 + i})`)
    }
    g(s.work, 'push', '-q', 'origin', 'main')
    patchState((st) => (st.dispatchSha = s.tip))
    return s.tip
  }
  const short7 = (sha: string) => sha.slice(0, 7)

  it("rehearses on a left-over rehearsal branch only when it holds the release commit's tree", async () => {
    const s = repo()
    const at = s.tip
    releasedBefore(s)
    const head = landMore(s)
    // Their own runs have not passed: the release stays on the commit before them
    patchState((st) => (st.ciBySha = { [head]: 'pending', [g(s.work, 'rev-parse', `${head}^`)]: 'pending' }))
    const branch = `chore/release-${NEXT}`
    // Another commit with the same tree: the rehearsal runs on it
    const same = g(s.work, 'commit-tree', g(s.work, 'rev-parse', `${at}^{tree}`), '-p', s.released, '-m', 'rehearsal candidate')
    g(s.work, 'push', '-q', 'origin', `${same}:refs/heads/${branch}`)
    runtime()
    patchState((st) => (st.dispatchSha = same))
    const started = await call('release', { step: 'rehearse', path: s.work, confirm: true })
    expect(started.isError, started.text).toBe(false)
    expect(remoteHas(s.origin, `refs/heads/${branch}`)).toBe(same)
    // The run is on the branch's commit, not the release commit: it is found and reported
    expect(started.data.run).toBe('https://github.com/ijun17/centralu/actions/runs/77')
    expect(started.data.summary).toContain(': https://github.com/ijun17/centralu/actions/runs/77.')
    expect(started.data.summary).not.toContain('does not list the run yet')
    // Tagged on that rehearsal; the branch is not at the release commit, so the tag leaves it
    patchState((st) => Object.assign(st.runs[0]!, { status: 'completed', conclusion: 'success' }))
    const tagged = await call('release', { step: 'tag', path: s.work, confirm: true })
    expect(tagged.isError, tagged.text).toBe(false)
    expect(remoteHas(s.origin, `refs/heads/${branch}`)).toBe(same)
    g(s.origin, 'tag', '-d', `v${NEXT}`)
    // Another tree on it: nothing is started, and nothing is moved
    g(s.work, 'push', '-q', '-f', 'origin', `${s.released}:refs/heads/${branch}`)
    patchState((st) => (st.runs.length = 0))
    const other = await call('release', { step: 'rehearse', path: s.work, confirm: true })
    expect(other.isError).toBe(true)
    expect(other.data.problems).toEqual([`The branch ${branch} on origin (${short7(s.released)}) holds another tree than the release commit ${short7(at)}; delete it, then rehearse again.`])
    expect(remoteHas(s.origin, `refs/heads/${branch}`)).toBe(s.released)
    expect(ghWrites()).toHaveLength(1)
  })

  // #1259: changes land after the fast tier, so main's own push run (the full tier) is the only evidence for a release
  it("refuses to tag a commit whose only green run is a batch's quick run, until main's own full run on it passes", async () => {
    const s = repo()
    releasedBefore(s)
    const batch = { event: 'workflow_dispatch', head_branch: 'queue/batch-1' }
    patchState((st) => {
      st.ci = 'green'
      // The runs GitHub has on the commits since the tag are the merge queue's batches' (workflow_dispatch on queue/batch-1), not main's push runs
      st.ciRunOverrides = { ...st.ciRunOverrides, [s.tip]: batch, [g(s.work, 'rev-parse', `${s.tip}^`)]: batch }
    })
    runtime()
    const refused = await call('release', { step: 'tag', path: s.work, version: NEXT, skipRehearsal: true, confirm: true })
    expect(refused.data.problems.join(' ')).toContain('has a fully green push run of its own yet')
    expect(remoteHas(s.origin, `refs/tags/v${NEXT}`)).toBeNull()
    // Main's own push run on it passed: CI is no longer a reason
    patchState((st) => (st.ciRunOverrides = {}))
    const status = await call('release', { step: 'tag', path: s.work, version: NEXT, skipRehearsal: true })
    expect(status.isError, status.text).toBe(false)
  })

  it('approves only the tag release run, only what GitHub says this login may approve', async () => {
    const s = repo()
    g(s.work, 'push', '-q', 'origin', `${s.tip}:refs/tags/v${NEXT}`)
    patchState((st) => {
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'waiting', conclusion: null, html_url: 'https://github.com/ijun17/centralu/actions/runs/61' }))
      st.jobs['61'] = [
        { name: 'check the tag against the repo', status: 'completed', conclusion: 'success' },
        { name: 'linux-x64', status: 'waiting', conclusion: null },
        { name: 'darwin-arm64', status: 'waiting', conclusion: null },
      ]
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: false, reviewers: [{ reviewer: { login: 'owner' } }] }]
    })
    runtime()
    const status = await call('release_status', { path: s.work })
    expect(status.data.phase).toBe('waiting-approval')
    expect(status.data.lines).toContain('Waiting for approval on npm-publish: linux-x64, darwin-arm64.')
    const cannot = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(cannot.data.problems).toEqual(['GitHub says this login may not approve npm-publish for this run (reviewers: owner). Approve on GitHub: https://github.com/ijun17/centralu/actions/runs/61'])

    patchState((st) => ((st.pending['61']![0] as { current_user_can_approve: boolean }).current_user_can_approve = true))
    const plan = await call('release', { step: 'approve', path: s.work })
    expect(plan.data.summary).toBe(
      `v${NEXT}'s release run waits for approval on npm-publish (linux-x64, darwin-arm64); nothing approved yet. Call again with confirm: true to approve, or approve on GitHub: https://github.com/ijun17/centralu/actions/runs/61`,
    )
    expect(ghWrites()).toEqual([])
    const r = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(r.data.summary).toBe(`Approved npm-publish for v${NEXT} (linux-x64, darwin-arm64): https://github.com/ijun17/centralu/actions/runs/61. The shim asks again once every platform job succeeds: approve with wait: true to approve it the moment it may go.`)
    expect(ghWrites()).toEqual([
      {
        args: ['api', '-X', 'POST', 'repos/ijun17/centralu/actions/runs/61/pending_deployments', '--input', '-'],
        stdin: JSON.stringify({ environment_ids: [7], state: 'approved', comment: `Approved through the project board's release tool for v${NEXT}.` }),
      },
    ])
  })

  it('selects the duplicate run waiting on the environment and offers a safe cancellation', async () => {
    const s = repo()
    g(s.work, 'push', '-q', 'origin', `${s.tip}:refs/tags/v${NEXT}`)
    patchState((st) => {
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'waiting', conclusion: null }))
      st.runs.push(run({ id: 62, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'in_progress', conclusion: null }))
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: true, reviewers: [] }]
    })
    runtime()
    const status = await call('release_status', { path: s.work })
    expect(status.data.lines).toContain(`Release run for v${NEXT}: waiting for approval, https://github.com/ijun17/centralu/actions/runs/61.`)
    expect(status.data.lines).toContain(`Duplicate release runs for v${NEXT}: https://github.com/ijun17/centralu/actions/runs/62.`)
    expect(status.data.lines).toContain('Before anything publishes, cancel a duplicate with release step cancel_duplicate (run: 62, confirm: true).')
    const plan = await call('release', { step: 'cancel_duplicate', run: 62, path: s.work })
    expect(plan.data.summary).toContain('Ready to cancel duplicate run 62')
    const cancelled = await call('release', { step: 'cancel_duplicate', run: 62, path: s.work, confirm: true })
    expect(cancelled.data.summary).toContain('Cancelled duplicate run 62')
    expect(gh.state<State>().cancelled).toEqual(['repos/ijun17/centralu/actions/runs/62/cancel'])
  })

  /** A tagged NEXT whose release run 61 waits on npm-publish with `jobs` */
})
