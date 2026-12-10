/** The release tool approving the platforms and the shim, with and without wait (the harness: project-board-release.test-helpers.ts) */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SLOW } from './test-timing.js'
import { APP, BRAND_VERSION, NEXT, REGISTRY_NAMES, type State, agent, call, g, gh, ghWrites, patchState, published, repo, run, runtime, useReleaseApp, holdRegistry } from './project-board-release.test-helpers.js'

useReleaseApp()

describe('release: approving the platforms and the shim', { timeout: 60_000 * SLOW }, () => {
  function waitingRelease(jobs: { name: string; status: string; conclusion: string | null }[]) {
    const s = repo()
    g(s.work, 'push', '-q', 'origin', `${s.tip}:refs/tags/v${NEXT}`)
    patchState((st) => {
      st.runs.push(run({ id: 61, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status: 'waiting', conclusion: null }))
      st.pending['61'] = [{ environment: { id: 7, name: 'npm-publish' }, current_user_can_approve: true, reviewers: [] }]
      st.jobs['61'] = jobs
    })
    runtime()
    return s
  }
  const PLATFORMS_WAITING = [
    { name: 'check the tag against the repo', status: 'completed', conclusion: 'success' },
    { name: 'linux-x64', status: 'waiting', conclusion: null },
  ]
  const SHIM_WAITING = [
    { name: 'check the tag against the repo', status: 'completed', conclusion: 'success' },
    { name: 'linux-x64', status: 'completed', conclusion: 'success' },
    { name: 'centralu (shim)', status: 'waiting', conclusion: null },
  ]
  const approvals = () => ghWrites().filter((w) => w.args[3]?.endsWith('/pending_deployments'))

  it('with wait, approves the platforms the moment the tagged commit turns green, and not before', async () => {
    const s = waitingRelease(PLATFORMS_WAITING)
    patchState((st) => (st.seq = { [`ci:${s.tip}`]: ['pending', 'pending', 'pending', 'green'] }))
    const r = await call('release', { step: 'approve', path: s.work, confirm: true, wait: true })
    expect(r.isError, r.text).toBe(false)
    expect(r.data.approved).toBe(true)
    expect(r.data.summary).toContain(`Approved npm-publish for v${NEXT} (linux-x64) after`)
    expect(r.data.lines).toContain(`The tagged commit's own CI at ${s.tip.slice(0, 7)}: green.`)
    expect(approvals()).toHaveLength(1)
    // Every pending answer was read before the one approval
    expect(gh.state<State>().seq![`ci:${s.tip}`]).toEqual(['green'])
  })

  it('without wait, the same pending CI still refuses at once', async () => {
    const s = waitingRelease(PLATFORMS_WAITING)
    patchState((st) => (st.seq = { [`ci:${s.tip}`]: ['pending', 'green'] }))
    const r = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(r.isError).toBe(true)
    expect(r.data.problems.join(' ')).toContain('must be green before npm-publish approval')
    expect(approvals()).toEqual([])
  })

  it('with wait, refuses without approving when the tagged CI fails while it waits', async () => {
    const s = waitingRelease(PLATFORMS_WAITING)
    patchState((st) => (st.seq = { [`ci:${s.tip}`]: ['pending', 'failing'] }))
    const r = await call('release', { step: 'approve', path: s.work, confirm: true, wait: true })
    expect(r.isError).toBe(true)
    expect(r.data.problems.join(' ')).toContain('must be green before npm-publish approval')
    expect(approvals()).toEqual([])
  })

  it('with wait, gives up after waitMinutes with what it still waits for, approving nothing', async () => {
    const s = waitingRelease(PLATFORMS_WAITING)
    patchState((st) => (st.ci = 'pending'))
    const r = await call('release', { step: 'approve', path: s.work, confirm: true, wait: true, waitMinutes: 0.005 })
    expect(r.isError, r.text).toBe(false)
    expect(r.data.approved).toBe(false)
    expect(r.data.timedOut).toBe(true)
    expect(r.data.summary).toMatch(/^Not approved: the gate did not pass within \d+ s of waiting, so nothing was approved\. Still: The tagged commit's own CI/)
    expect(approvals()).toEqual([])
  })

  it('with wait, waits for the shim to be asked for, then approves it once its packages show on the registry', async () => {
    const s = waitingRelease(SHIM_WAITING)
    published(s.tip)
    patchState((st) => {
      // The platforms still building: nothing waits on the environment for the first reads
      st.seq = { 'pending:61': [[], [], [], [], st.pending['61']] }
      st.registryHidden = { [REGISTRY_NAMES[0]!]: 2 }
    })
    const r = await call('release', { step: 'approve', path: s.work, confirm: true, wait: true })
    expect(r.isError, r.text).toBe(false)
    expect(r.data.approved).toBe(true)
    expect(r.data.lines).toContain('This is the shim: the last moment anything is reversible (docs/releasing.md).')
    expect(r.data.lines.join(' ')).toContain(`the ${REGISTRY_NAMES.length} packages it needs are on the registry at ${NEXT} from ${s.tip.slice(0, 7)}`)
    expect(approvals()).toHaveLength(1)
    expect(gh.state<State>().registryHidden).toEqual({ [REGISTRY_NAMES[0]!]: 0 })
  })

  it('refuses the shim while a package is not on the registry, from another commit, or a platform job failed', async () => {
    const s = waitingRelease(SHIM_WAITING)
    published(s.tip, REGISTRY_NAMES.slice(1))
    const missing = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(missing.isError).toBe(true)
    expect(missing.data.problems).toEqual([`Not on the registry at ${NEXT} yet: ${REGISTRY_NAMES[0]}.`])

    published('f'.repeat(40))
    const other = await call('release', { step: 'approve', path: s.work, confirm: true, wait: true })
    expect(other.isError).toBe(true)
    expect(other.data.problems[0]).toBe(`${REGISTRY_NAMES[0]}@${NEXT} is on the registry from fffffff, not from ${s.tip.slice(0, 7)}; the shim would pin other code. Bump to the next prerelease.`)

    published(s.tip)
    patchState((st) => (st.jobs['61'] = [SHIM_WAITING[0]!, { name: 'linux-x64', status: 'completed', conclusion: 'failure' }, SHIM_WAITING[2]!]))
    const failed = await call('release', { step: 'approve', path: s.work, confirm: true, wait: true })
    expect(failed.isError).toBe(true)
    expect(failed.data.problems).toEqual(['Not every platform job succeeded (linux-x64: failure); the shim may not go out before all of them have.'])
    expect(approvals()).toEqual([])

    // The verify jobs a tag push skipped, its tree verified by a rehearsal (#2723), are no failure
    patchState((st) => (st.jobs['61'] = [...SHIM_WAITING, { name: 'verify darwin-arm64 (1)', status: 'completed', conclusion: 'skipped' }]))
    const ok = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(ok.data.approved, ok.text).toBe(true)
  })

  /** build.yml with these jobs, by name */
  const buildYml = (...names: string[]) => `on:\n  push:\n  pull_request:\njobs:\n${names.map((n, i) => `  job${i}:\n    name: ${n}\n    runs-on: ubuntu-24.04\n`).join('')}`

  it("judges the tagged commit by its own workflow's checks, not main's newer ones", async () => {
    const s = waitingRelease(PLATFORMS_WAITING)
    patchState((st) => {
      st.noProtection = true
      // main's workflow gained a job after the tag; the tagged commit's run never had it
      st.files['.github/workflows/build.yml'] = buildYml('build', 'windows tests (vitest 1/2)')
      st.filesAt = { [s.tip]: { '.github/workflows/build.yml': buildYml('build') } }
    })
    const r = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(r.isError, r.text).toBe(false)
    expect(r.data.approved).toBe(true)
  })

  it('with wait, refuses at once when the build runs completed without a required check', async () => {
    const s = waitingRelease(PLATFORMS_WAITING)
    patchState((st) => {
      st.noProtection = true
      st.filesAt = { [s.tip]: { '.github/workflows/build.yml': buildYml('build', 'never reported') } }
    })
    const r = await call('release', { step: 'approve', path: s.work, confirm: true, wait: true, waitMinutes: 0.05 })
    expect(r.isError, r.text).toBe(true)
    expect(r.data.problems.join(' ')).toContain('Its build runs have all completed without reporting never reported, so waiting will not bring them')
    expect(approvals()).toEqual([])
  })

  it('does not approve the shim past its gate while GitHub lists no waiting job yet', async () => {
    const s = waitingRelease(SHIM_WAITING)
    // Nothing on the registry: only the shim gate stands in the way
    patchState((st) => (st.seq = { 'jobs:61': [[SHIM_WAITING[0], SHIM_WAITING[1], { ...SHIM_WAITING[2], status: 'queued' }], SHIM_WAITING] }))
    const first = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(first.isError).toBe(true)
    expect(first.data.problems).toEqual([`GitHub says the release run for v${NEXT} waits on npm-publish but lists no waiting job yet, so which approval it is cannot be told.`])
    const second = await call('release', { step: 'approve', path: s.work, confirm: true })
    expect(second.isError).toBe(true)
    expect(second.data.problems[0]).toContain(`Not on the registry at ${NEXT} yet`)
    expect(approvals()).toEqual([])
  })

  it('with wait, approves nothing once the call is cancelled, even when the gate then passes', async () => {
    const s = waitingRelease(SHIM_WAITING)
    published(s.tip)
    let release!: () => void
    const hold = new Promise<void>((r) => (release = r))
    const asked = new Promise<void>((r) => holdRegistry(hold, r))
    const abort = new AbortController()
    const answer = call('release', { step: 'approve', path: s.work, confirm: true, wait: true }, agent, abort.signal)
    await asked
    abort.abort()
    expect((await answer).data.status).toBe('cancelled')
    // Let the cancellation reach the app before the registry answers and the gate passes
    await new Promise((r) => setTimeout(r, 1_000 * SLOW))
    holdRegistry(null)
    release()
    await new Promise((r) => setTimeout(r, 2_000 * SLOW))
    expect(approvals()).toEqual([])
  })

  it('with wait, refuses when the release run changes under it', async () => {
    const s = waitingRelease(PLATFORMS_WAITING)
    const at = (id: number, status: string) => run({ id, event: 'push', head_branch: `v${NEXT}`, head_sha: s.tip, status, conclusion: null })
    patchState((st) => {
      st.seq = { tagRuns: [[at(61, 'in_progress')], [at(62, 'waiting'), at(61, 'in_progress')]], 'pending:61': [[]] }
      st.pending['62'] = st.pending['61']!
      st.jobs['62'] = PLATFORMS_WAITING
    })
    const r = await call('release', { step: 'approve', path: s.work, confirm: true, wait: true })
    expect(r.isError, r.text).toBe(true)
    expect(r.data.problems).toEqual([`The release run for v${NEXT} is now 62, not run 61 this wait started on; nothing was approved. Look at both runs before approving.`])
    expect(approvals()).toEqual([])
  })

  it('refuses to approve a version with no tag, and says so when nothing waits', async () => {
    const s = repo()
    runtime()
    const r = await call('release', { step: 'approve', path: s.work, version: NEXT, confirm: true })
    expect(r.data.problems).toEqual([`v${NEXT} is not tagged; there is no release run to approve.`])
    patchState((st) => st.runs.push(run({ id: 60, event: 'push', head_branch: `v${BRAND_VERSION}`, head_sha: s.released })))
    const done = await call('release', { step: 'approve', path: s.work, version: BRAND_VERSION, confirm: true })
    expect(done.isError).toBe(false)
    expect(done.data.summary).toBe(`The release run for v${BRAND_VERSION} succeeded: https://github.com/ijun17/centralu/actions/runs/60; nothing waits for approval.`)
    expect(ghWrites()).toEqual([])
  })

  it('never writes into the app folder or leaves refs behind', async () => {
    const s = repo()
    runtime()
    await call('release_status', { path: s.work })
    await call('release', { step: 'tag', path: s.work })
    expect(g(s.work, 'for-each-ref', 'refs/centralu-release')).toBe('')
    expect(existsSync(join(APP, 'private-words.json'))).toBe(false)
  })
})
