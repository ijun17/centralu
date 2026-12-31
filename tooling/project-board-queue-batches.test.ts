import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitWrapper, removeFakeDir } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { fakeBrokerHost } from '../packages/agent-host/src/miniapps/runtime/test-helpers.js'
import { acknowledge, dueReposts, markReposted, noticeText, unacked, watchStart } from '../.centralu/apps/project-board/notice-acks.mjs'
import { SLOW } from './test-timing.js'
import { g, githubStandIn } from './git-fixture.test-helpers.js'
import { emptyQueue, pushEvent, quickLanded, normalize, watchState } from '../.centralu/apps/project-board/queue.mjs'
import { ranNoJob } from '../.centralu/apps/project-board/batch.mjs'
import { evaluateChecks } from '../.centralu/apps/project-board/ci.mjs'
import { R, SHA, SHA2, A, B, C, type Row, check, NOW, ghCheck, green, ghRun, ghPr, type Gh, ghState, root, rt, fake, IDLE_SERVER, TIERS, NO_BATCH, FAST_LAND, REAL_QUICK, runtime, call, gh, patchGh, writes, ghCalls, queueFile, queueOnDisk, notices, until, polls, stateOf, morePolls, suiteCheck, ownRun, ownChecks, BATCH_HEAD, batchRun, batchChecks, batchState, batchesOnDisk, batchEvents, short2, watch, seedQueue, itemsOnDisk, appTmp, forgetApp } from './project-board-queue.test-helpers.js'

describe('the merge queue batches pull requests waiting for CI into one run (#962)', { timeout: 240_000 * SLOW }, () => {
  it('builds queue/batch-1 from main, runs CI on it once, cancels their own waiting runs, and lands each in order on the tested tree', async () => {
    runtime(batchState())
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'merged', 'both to land')
    await until(() => batchesOnDisk()[0]?.state === 'done', 'the batch to end')
    expect(writes().map(short2)).toEqual([
      'branch queue/batch-1',
      `merge-into ${A}`,
      `merge-into ${B}`,
      'dispatch queue/batch-1',
      'cancel 901',
      'cancel 902',
      `status ${A}`,
      'merge 77',
      'delete feat/b77',
      `status ${B}`,
      'merge 78',
      'delete feat/b78',
      'delete queue/batch-1',
    ])
    expect(writes()[0]).toEqual(['branch', 'queue/batch-1', 'main0'])
    expect(writes()[1]).toEqual(['merge-into', A, 'queue/batch-1'])
    const merges = writes().filter((w) => w[0] === 'merge')
    expect(merges[0]![2]).toEqual(expect.arrayContaining(['--squash', '--match-head-commit', A, '--subject', 'feat(apps): change 77 (#77)']))
    expect(merges[1]![2]).toEqual(expect.arrayContaining(['--match-head-commit', B]))
    expect(writes().find((w) => w[0] === 'status')).toEqual(['status', A, 'success', 'merge-queue', 'Passed CI in queue/batch-1 with #78'])
    expect(notices().map((e) => e.text)).toEqual([
      'Merge queue: merged #77 (feat(apps): change 77) as abcdef1, "feat(apps): change 77 (#77)". Tested in batch queue/batch-1 with #78.',
      'Merge queue: merged #78 (feat(apps): change 78) as abcdef1, "feat(apps): change 78 (#78)". Tested in batch queue/batch-1 with #77.',
    ])
    expect(batchEvents().at(-1)).toBe('Batch queue/batch-1: landed #77, #78; main at main-78 is the tree CI tested.')
    expect(writes().filter((w) => w[0].startsWith('rerun'))).toEqual([])
  })

  it('splits a red batch at once, without rerunning a test failure: two go back to their own CI, whose cancelled runs are rerun, and land from there', async () => {
    const landsAlone = (pr: number, head: string, id: number, suite: number) => ({
      runs: { [head]: [ownRun(pr, head, id, suite, 'success', 2)] },
      checks: { [head]: ownChecks(suite, 'success') },
      prs: { [String(pr)]: ghPr(pr, { headRefOid: head, mergeStateStatus: 'CLEAN' }) },
    })
    const base = batchState()
    runtime(
      batchState({
        on: {
          ...base.on,
          'dispatch:queue/batch-1': { runs: { [BATCH_HEAD]: [batchRun('failure')] }, checks: { [BATCH_HEAD]: batchChecks('failure') } },
          'rerun:901': landsAlone(77, A, 901, 5001),
          'rerun:902': landsAlone(78, B, 902, 5002),
        },
      }),
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'merged', 'both to land on their own')
    const order = writes().map(short2)
    expect(order.slice(0, 6)).toEqual(['branch queue/batch-1', `merge-into ${A}`, `merge-into ${B}`, 'dispatch queue/batch-1', 'cancel 901', 'cancel 902'])
    expect(order).not.toContain('rerun-failed 950')
    expect(order).toContain('delete queue/batch-1')
    expect(order.filter((w) => w.startsWith('rerun ')).sort()).toEqual(['rerun 901', 'rerun 902'])
    expect(order.filter((w) => w.startsWith('status'))).toEqual([])
    expect(batchesOnDisk().map((b) => b.state)).toEqual(['failed'])
    expect(batchEvents().some((t) => t.includes('"windows tests" (job 62) failed at batch-b') && t.includes('test or build failure') && t.includes('Split'))).toBe(true)
    expect(batchesOnDisk()).toHaveLength(1)
  })

  it('stops landing when main is not the tree the batch had before the next one, and sends that one back to its own CI without blaming it', async () => {
    runtime(batchState({ mainDrift: true }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'stopped', 'the batch to stop')
    await until(() => writes().some((w) => short2(w) === 'rerun 902'), "#78's own run to be rerun")
    const order = writes().map(short2)
    expect(order).toContain('merge 77')
    expect(order).not.toContain('merge 78')
    expect(order).not.toContain(`status ${B}`)
    expect(batchEvents()).toContain('Batch queue/batch-1: stopped before #78: main is not the tree the batch had before #78 (something else landed) (#77 landed). That is no fault of #78: it is tested again on the new main.')
    expect(batchEvents().at(-1)).toBe('Batch queue/batch-1: #78 goes on with its own CI. Too few are left to form a batch.')
    const q = await call('merge_queue', { all: true })
    expect(q.data.queue.find((i: any) => i.pr === 78)).toMatchObject({ state: 'ci', batch: null })
    expect(queueOnDisk().items.find((i: any) => i.pr === 78).batchless).toBeUndefined()
    expect(queueOnDisk().items.find((i: any) => i.pr === 78).alone).toBeUndefined()
    expect(notices().filter((e) => e.kind === 'attention')).toEqual([])
  })

  it("reads the branch until it shows the batch's last commit before it starts CI on it (#2201)", async () => {
    runtime(batchState({ headStale: { n: 2 } }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'merged', 'both to land')
    expect(gh().headReads).toBe(3)
    expect(gh().dispatched.map((d: { ref: string }) => d.ref)).toEqual(['queue/batch-1'])
  })

  it('starts CI once more when the run that came is on another commit, says so, and does so only once', async () => {
    runtime(batchState({ dispatchStale: 5 }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => batchEvents().some((t) => t.includes('it was started again')), 'the second dispatch')
    await morePolls(6)
    expect(gh().dispatched.map((d: { ref: string }) => d.ref)).toEqual(['queue/batch-1', 'queue/batch-1'])
    expect(batchEvents().filter((t) => t.includes('it was started again'))).toEqual([`Batch queue/batch-1: CI started on another commit than the batch's batch-b (GitHub did not show the branch there yet), so it was started again.`])
    expect(batchesOnDisk()[0].redispatched).toBeTruthy()
    expect(writes().filter((w) => w[0] === 'cancel' && w[1] === '960')).toHaveLength(1)
  })

  it('lands the batch from the run of the second dispatch', async () => {
    runtime(batchState({ dispatchStale: 1 }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'merged', 'both to land')
    expect(gh().dispatched).toHaveLength(2)
  })

  it("reruns a batch whose job was cancelled at its time limit once, then sends its pull requests back saying the limit was hit again", async () => {
    const base = batchState()
    runtime(
      batchState({
        annotations: { '62': [{ message: 'The job running on runner GitHub Actions 3 has exceeded the maximum execution time of 30 minutes.' }] },
        on: {
          ...base.on,
          'dispatch:queue/batch-1': { runs: { [BATCH_HEAD]: [batchRun('cancelled')] }, checks: { [BATCH_HEAD]: batchChecks('cancelled') } },
          'rerun:950': { runs: { [BATCH_HEAD]: [batchRun('cancelled', 2)] } },
        },
      }),
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'dropped', 'the batch to be dropped')
    expect(writes().map(short2).filter((w) => w.endsWith(' 950'))).toEqual(['rerun 950'])
    expect(batchesOnDisk()[0].why).toContain('"windows tests" (job 62) hit its time limit again')
  })

  it('cancels none of their own runs when GitHub refuses to start CI on their batch, does not batch them again on that head, and lists the queue in the order it was made', async () => {
    runtime(batchState({ dispatchError: "Workflow does not have 'workflow_dispatch' trigger (HTTP 422)" }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'dropped', 'the batch to be dropped')
    await morePolls(4)
    expect(writes().map(short2)).toEqual(['branch queue/batch-1', `merge-into ${A}`, `merge-into ${B}`, 'delete queue/batch-1'])
    expect(batchesOnDisk()).toHaveLength(1)
    expect(batchesOnDisk()[0].why).toContain("does not have 'workflow_dispatch' trigger")
    const q = await call('merge_queue')
    expect(q.data.queue.map((i: any) => [i.pr, i.state, i.batch])).toEqual([
      [77, 'ci', null],
      [78, 'ci', null],
    ])
    const readAt = (v: any, pr: number) => v.queue.find((i: any) => i.pr === pr).updatedAt as string
    for (const [first, last] of [
      [77, 78],
      [78, 77],
    ] as const) {
      const v = await until((x) => readAt(x, last) > readAt(x, first), `#${last} to be read after #${first}`)
      expect(v.queue.map((i: any) => i.pr)).toEqual([77, 78])
    }
  })

  describe('when GitHub does not start CI on a batch, with two tiers of CI', () => {
    const quick = [ghCheck('full tier', 'skipped', 10), ghCheck('verify', 'success', 11), ghCheck('windows tests', 'success', 12)]
    const full = [suiteCheck('full tier', 'success', 60, 6000), ...batchChecks('success')]
    const ready = (patch: Gh = {}) =>
      batchState({
        runs: { [A]: [ownRun(77, A, 901, 5001, 'success')], [B]: [ownRun(78, B, 902, 5002, 'success')] },
        checks: { [A]: quick, [B]: quick },
        on: { 'dispatch:queue/batch-1': { runs: { [BATCH_HEAD]: [batchRun('success')] }, checks: { [BATCH_HEAD]: full } } },
        ...patch,
      })
    const queueBoth = async () => {
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await call('queue_merge', { pr: 78, owner: 'tester' })
    }

    it("tries each pull request alone once after a refusal, then tells its session in GitHub's words", async () => {
      runtime(ready({ dispatchError: "Workflow does not have 'workflow_dispatch' trigger (HTTP 422)" }), TIERS)
      await queueBoth()
      await until((x) => stateOf(x, 77) === 'attention' && stateOf(x, 78) === 'attention', 'both to need attention')
      await morePolls(4)
      expect(batchesOnDisk().map((b) => [b.members.map((m: any) => m.pr), b.state])).toEqual([
        [[77, 78], 'dropped'],
        [[77], 'dropped'],
        [[78], 'dropped'],
      ])
      const told = notices().filter((e) => e.kind === 'attention')
      expect(told).toHaveLength(2)
      for (const e of told) expect(e.text).toContain("does not have 'workflow_dispatch' trigger")
      expect(writes().filter((w) => ['cancel', 'merge'].includes(w[0]))).toEqual([])
    })

    it('pauses on a 5xx, keeps the batch, and builds and lands it once GitHub answers', async () => {
      runtime(ready({ dispatchError: 'HTTP 500: Internal Server Error' }), { ...TIERS, PROJECT_BOARD_QUEUE_STEP_MS: '61000' })
      await queueBoth()
      await until((x) => x.pause?.kind === 'outage', 'the pause')
      expect(batchesOnDisk().map((b) => b.state)).toEqual(['building'])
      patchGh((st) => delete st.dispatchError)
      await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'merged', 'both to land')
      expect(batchesOnDisk()).toHaveLength(1)
      expect(gh().dispatched).toHaveLength(1)
      expect(notices().filter((e) => e.kind === 'attention')).toEqual([])
    })

    it("ends the pause with the batch's own step, so the next outage starts from one minute again", async () => {
      runtime(ready({ dispatchError: 'HTTP 500: Internal Server Error', on: {} }), { ...TIERS, PROJECT_BOARD_QUEUE_STEP_MS: '61000' })
      await queueBoth()
      await until((x) => x.pause?.ms > 60_000, 'the second pause')
      patchGh((st) => delete st.dispatchError)
      await until(() => batchesOnDisk()[0]?.state === 'ci', 'the batch to be built')
      expect(queueOnDisk().pause).toBeNull()
    })
  })

  it('makes no batch again with one that conflicts, when too few are left to batch', async () => {
    runtime(batchState({ conflicts: [B] }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'dropped', 'the batch to be dropped')
    await morePolls(6)
    expect(batchesOnDisk()).toHaveLength(1)
    expect(writes().map(short2)).toEqual(['branch queue/batch-1', `merge-into ${A}`, `merge-into ${B}`, 'delete queue/batch-1'])
    expect(queueOnDisk().items.find((i: any) => i.pr === 78).batchless).toBe(B)
  })

  it('never deletes a batch branch it did not make, and carries on with the next name', async () => {
    runtime(batchState({ refs: ['refs/heads/queue/batch-1'] }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => writes().some((w) => short2(w) === 'dispatch queue/batch-2'), 'the next batch to start')
    expect(writes().map(short2).slice(0, 4)).toEqual(['branch queue/batch-2', `merge-into ${A}`, `merge-into ${B}`, 'dispatch queue/batch-2'])
    expect(writes().map(short2)).not.toContain('delete queue/batch-1')
    expect(batchEvents().filter((t) => t.includes('queue/batch-1 could not be made'))).toHaveLength(1)
  })

  it('never deletes the batch branch when it ends after three errors before the queue made it', async () => {
    runtime(batchState({ mainError: true }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'error', 'the batch to end in errors')
    await morePolls(4)
    expect(writes().map(short2)).toEqual([])
    expect(batchesOnDisk()).toHaveLength(1)
  })

  it('writes down each run it cancels before cancelling it', async () => {
    runtime(batchState({ cancelError: 'API rate limit exceeded for user ID 1. (HTTP 403)' }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => queueOnDisk().pause?.kind === 'rate', 'the pause')
    expect(batchesOnDisk()[0].cancelled.map((c: any) => [c.pr, c.run, c.suite])).toEqual([[77, 901, 5001]])
  })

  it('leaves out one GitHub will not merge into the batch (not a conflict), and never batches it again on that head', async () => {
    runtime(batchState({ mergeErrors: [B] }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'dropped', 'the batch to be dropped')
    await morePolls(6)
    expect(batchesOnDisk()).toHaveLength(1)
    expect(queueOnDisk().items.find((i: any) => i.pr === 78).batchless).toBe(B)
    expect(batchEvents().find((t) => t.includes('would not merge'))).toContain('GitHub would not merge #78 into it')
  })

  describe('when the answer to a write on the batch branch is lost (#1961)', () => {
    const fresh = async (state: Gh) => {
      await rt?.dispose({ awaitTree: true })
      forgetApp()
      await removeFakeDir(join(root, 'data'))
      mkdirSync(join(root, 'data'))
      runtime(state)
    }
    const landsBoth = async () => {
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await call('queue_merge', { pr: 78, owner: 'tester' })
      await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'merged', 'both to land')
      await until(() => batchesOnDisk()[0]?.state === 'done', 'the batch to end')
    }

    it('counts the member merged when the branch moved, and builds, tests and lands the batch with it', async () => {
      runtime(batchState({ intoLost: [A] }))
      await landsBoth()
      expect(writes().map(short2).slice(0, 4)).toEqual(['branch queue/batch-1', `merge-into ${A}`, `merge-into ${B}`, 'dispatch queue/batch-1'])
      expect(batchesOnDisk()[0].steps).toEqual([
        { pr: 77, head: A, sha: `batch-${A}`, tree: `tree-${A}` },
        { pr: 78, head: B, sha: `batch-${B}`, tree: `tree-${B}` },
      ])
      expect(batchEvents().filter((t) => t.includes('would not merge'))).toEqual([])
      expect(batchEvents().at(-1)).toBe('Batch queue/batch-1: landed #77, #78; main at main-78 is the tree CI tested.')
      expect(gh().headReads).toBe(2)
    })

    it('drops the batch when the branch cannot be read afterwards, and goes on with none of it', async () => {
      runtime(batchState({ intoLost: [A], headLost: { n: 1 } }))
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await call('queue_merge', { pr: 78, owner: 'tester' })
      await until(() => batchesOnDisk()[0]?.state === 'dropped', 'the batch to be dropped')
      expect(writes().map(short2).slice(0, 3)).toEqual(['branch queue/batch-1', `merge-into ${A}`, 'delete queue/batch-1'])
      expect(batchEvents().find((t) => t.includes('was lost'))).toMatch(/GitHub's answer to merging #77 into it was lost .*, and the branch could not be read afterwards/)
      expect(queueOnDisk().items.some((i: any) => i.batchless)).toBe(false)
      expect(queueOnDisk().pause).toMatchObject({ kind: 'outage', reason: expect.stringContaining('EOF') })
      await polls(6)
      expect(batchesOnDisk()).toHaveLength(1)
    })

    it('drops the batch, blaming no one, when the branch did not move (the answer was lost before GitHub merged it, or GitHub is still at it)', async () => {
      runtime(batchState({ intoDropped: [B] }))
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await call('queue_merge', { pr: 78, owner: 'tester' })
      await until(() => batchesOnDisk()[0]?.state === 'dropped', 'the batch to be dropped')
      expect(writes().map(short2).slice(0, 4)).toEqual(['branch queue/batch-1', `merge-into ${A}`, `merge-into ${B}`, 'delete queue/batch-1'])
      expect(queueOnDisk().items.some((i: any) => i.batchless)).toBe(false)
      expect(batchEvents().find((t) => t.includes('was lost'))).toContain("GitHub's answer to merging #78 into it was lost")
      expect(gh().headReads).toBe(1)
      await polls(6)
      expect(batchesOnDisk()).toHaveLength(1)
      expect(writes().filter((w) => w[0] === 'branch')).toHaveLength(1)
      expect(queueOnDisk().pause.kind).toBe('outage')
      await fresh(batchState({ mergeErrors: [B] }))
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await call('queue_merge', { pr: 78, owner: 'tester' })
      await until(() => batchesOnDisk()[0]?.state === 'dropped', 'the batch to be dropped')
      expect(queueOnDisk().items.find((i: any) => i.pr === 78).batchless).toBe(B)
      expect(gh().headReads ?? 0).toBe(0)
    })
  })

  it('builds the next batch on a branch of its own once the pause after a lost answer is over, and lands it', async () => {
    const base = batchState()
    const second = { ...batchRun('success'), id: 951, head_branch: 'queue/batch-2' }
    runtime(batchState({ intoDropped: [B], on: { ...base.on, 'dispatch:queue/batch-2': { runs: { [BATCH_HEAD]: [second] }, checks: { [BATCH_HEAD]: batchChecks('success') } } } }), { PROJECT_BOARD_QUEUE_STEP_MS: '61000' })
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until((x) => x.pause?.kind === 'outage', 'the pause')
    patchGh((st) => delete st.intoDropped)
    await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'merged', 'both to land')
    expect(batchesOnDisk().map((b) => [b.branch, b.state])).toEqual([
      ['queue/batch-1', 'dropped'],
      ['queue/batch-2', expect.stringMatching(/landing|done/)],
    ])
    expect(gh().dispatched.map((d: { ref: string }) => d.ref)).toEqual(['queue/batch-2'])
  })

  it("does not batch a fork's pull request", async () => {
    const base = batchState()
    runtime(
      batchState({
        prs: {
          ...base.prs,
          '78': ghPr(78, { headRefOid: B, mergeStateStatus: 'UNSTABLE', isCrossRepository: true }),
        },
      }),
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await morePolls(9)
    expect(batchesOnDisk()).toEqual([])
    expect(writes()).toEqual([])
  })

  it('leaves out one that conflicts with the ones before it, and batches the rest', async () => {
    const base = batchState()
    runtime(
      batchState({
        prs: { ...base.prs, '79': ghPr(79, { headRefOid: C, mergeStateStatus: 'UNSTABLE' }) },
        runs: { ...base.runs, [C]: [ownRun(79, C, 903, 5003)] },
        checks: { ...base.checks, [C]: ownChecks(5003, null) },
        conflicts: [C],
      }),
      { PROJECT_BOARD_QUEUE_BATCH_MIN: '3' },
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 79, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'landing' || batchesOnDisk()[0]?.state === 'done', 'the batch to pass')
    const order = writes().map(short2)
    expect(order.slice(0, 7)).toEqual(['branch queue/batch-1', `merge-into ${A}`, `merge-into ${C}`, `merge-into ${B}`, 'dispatch queue/batch-1', 'cancel 901', 'cancel 902'])
    expect(order).not.toContain('cancel 903')
    const item = queueOnDisk().items.find((i: any) => i.pr === 79)
    expect(item).toMatchObject({ state: 'ci', batchless: C })
    expect(item.batch).toBeUndefined()
    expect(batchEvents().find((t) => t.includes('conflicted'))).toContain('#79 conflicted with the ones before, and goes on with its own CI.')
  })
})

describe('the merge queue lands only from a full run, with two tiers of CI', { timeout: 240_000 * SLOW }, () => {
  const quickChecks = (conclusion = 'success') => [ghCheck('full tier', 'skipped', 10), ghCheck('verify', conclusion, 11), ghCheck('windows tests', 'success', 12), ghCheck('macos tests', 'success', 13)]
  const fullChecks = (suite: number, conclusion = 'success', tier = 'success') => [
    suiteCheck('full tier', tier, suite * 10, suite),
    suiteCheck('verify', 'success', suite * 10 + 1, suite),
    suiteCheck('windows tests', conclusion, suite * 10 + 2, suite),
    suiteCheck('macos tests', 'success', suite * 10 + 3, suite),
  ]
  const ONE = `batch-${SHA}`
  const oneRun = (conclusion: string | null, attempt = 1) => ghRun(conclusion, attempt, ONE, { id: 950, head_branch: 'queue/batch-1', event: 'workflow_dispatch', check_suite_id: 6000 })
  const tieredState = (patch: Gh = {}) =>
    ghState({
      checks: { [SHA]: quickChecks() },
      on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun('success')] }, checks: { [ONE]: fullChecks(6000) } } },
      ...patch,
    })

  describe('a release run waiting for a runner (#2115)', () => {
    const release = (status: string) => ({ id: 7001, status, conclusion: null, event: 'push', head_branch: 'v1.0.0', head_sha: 'f'.repeat(40) })
    const waiting = (jobStatus: string) => ({ jobs: { 7001: [{ id: 1, name: 'centralu (shim)', status: jobStatus, conclusion: null, steps: [] }] } })
    const hold = (extra: object = {}) => ({ ...TIERS, PROJECT_BOARD_QUEUE_RUNNER_HOLD: JSON.stringify({ workflows: ['release.yml'], ...extra }), PROJECT_BOARD_QUEUE_RUNNER_HOLD_MS: '0' })

    it('forms no batch while a job of the release run is queued, says so, and forms it once nothing waits', async () => {
      runtime(tieredState({ releaseRuns: { 'release.yml': [release('in_progress')] }, ...waiting('queued') }), hold())
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await morePolls(10)
      expect(writes()).toEqual([])
      expect(batchesOnDisk()).toEqual([])
      expect(queueOnDisk().runnerHold).toMatchObject({ why: 'release.yml run 7001 has 1 job waiting for a runner' })
      expect((await call('merge_queue')).text).toContain('New batches are held: release.yml run 7001 has 1 job waiting for a runner')
      patchGh((st) => (st.jobs[7001][0].status = 'in_progress'))
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(queueOnDisk().runnerHold).toBeUndefined()
    })

    it('keeps the hold, and its bound, when the pull request is queued again meanwhile, and starts a new one for another run', async () => {
      runtime(tieredState({ releaseRuns: { 'release.yml': [release('in_progress')] }, ...waiting('queued') }), hold())
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await until(() => queueOnDisk().runnerHold, 'the hold')
      const since = queueOnDisk().runnerHold.since
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await morePolls(10)
      expect(queueOnDisk().runnerHold.since).toBe(since)
      patchGh((st) => {
        st.releaseRuns['release.yml'] = [{ ...release('in_progress'), id: 7002 }]
        st.jobs = { 7002: st.jobs[7001] }
      })
      await until(() => queueOnDisk().runnerHold?.run === 'release.yml 7002', 'the hold of the other run')
      expect(queueOnDisk().runnerHold.since).not.toBe(since)
    })

    it("holds for main's full run with a job queued when mainRuns is on (this repository leaves it off: after every landing a main run has queued jobs)", async () => {
      const main = ghRun(null, 1, SHA, { id: 7100, head_branch: 'main', event: 'push' })
      runtime(
        tieredState({ branchRuns: { main: [main] }, jobs: { 7100: [{ id: 2, name: 'e2e (chromium 1/10)', status: 'queued', conclusion: null, steps: [] }] } }),
        { ...hold({ workflows: [], mainRuns: true }), PROJECT_BOARD_QUEUE_GUARD: 'on' },
      )
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await until(() => queueOnDisk().runnerHold, 'the hold')
      expect(queueOnDisk().runnerHold).toMatchObject({ why: "main's full tier run 7100 has 1 job waiting for a runner" })
      expect(batchesOnDisk()).toEqual([])
    })

    it('holds for no longer than maxMinutes, so jobs that never start cannot stop the queue', async () => {
      runtime(tieredState({ releaseRuns: { 'release.yml': [release('queued')] }, ...waiting('queued') }), hold({ maxMinutes: 0.001 }))
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(queueOnDisk().runnerHoldSince).toHaveProperty(['release.yml 7001'])
    })

    describe('the limit is kept for the run, not for the hold', () => {
      const batchRun = (id: number, suite: number) => ghRun('success', 1, ONE, { id, head_branch: `queue/batch-${id - 950}`, event: 'workflow_dispatch', check_suite_id: suite })
      const many = (n: number) => ({
        releaseRuns: { 'release.yml': [release('queued')] },
        ...waiting('queued'),
        prs: Object.fromEntries(Array.from({ length: n }, (_, i) => [String(77 + i), ghPr(77 + i)])),
        on: Object.fromEntries(Array.from({ length: n }, (_, i) => [`dispatch:queue/batch-${i + 1}`, { runs: { [ONE]: [i ? batchRun(951 + i, 6000 + i) : oneRun('success')] }, checks: { [ONE]: fullChecks(6000 + i) } }])),
      })
      const since = () => queueOnDisk().runnerHoldSince?.['release.yml 7001']

      it('does not wait again for a run after the queue went idle and filled, with GitHub failing, or with no job of the run queued meanwhile', async () => {
        runtime(tieredState(many(5)), hold({ maxMinutes: 0.001 }))
        await call('queue_merge', { pr: 77, owner: 'tester' })
        await until((x) => stateOf(x) === 'merged', 'the first merge')
        const first = since()
        expect(first).toBeTruthy()
        patchGh((st) => (st.releaseRunsError = 'HTTP 500'))
        await call('queue_merge', { pr: 78, owner: 'tester' })
        await until((x) => stateOf(x, 78) === 'merged', 'the merge while GitHub fails')
        patchGh((st) => delete st.releaseRunsError)
        expect(queueOnDisk().runnerHold).toBeUndefined()
        expect(since()).toBe(first)
        patchGh((st) => (st.jobs[7001][0].status = 'in_progress'))
        await call('queue_merge', { pr: 79, owner: 'tester' })
        await until((x) => stateOf(x, 79) === 'merged', 'the merge with the job running')
        expect(since()).toBe(first)
        patchGh((st) => (st.jobs[7001][0].status = 'queued'))
        await call('queue_merge', { pr: 80, owner: 'tester' })
        await until(() => queueOnDisk().runnerHold, 'the look at the run')
        expect(queueOnDisk().runnerHold).toMatchObject({ run: 'release.yml 7001', since: first, expired: true })
        await until((x) => stateOf(x, 80) === 'merged', 'the merge')
        expect(since()).toBe(first)
      })

      it('forgets the run once it is over', async () => {
        runtime(tieredState(many(2)), hold({ maxMinutes: 0.001 }))
        await call('queue_merge', { pr: 77, owner: 'tester' })
        await until((x) => stateOf(x) === 'merged', 'the first merge')
        expect(since()).toBeTruthy()
        patchGh((st) => (st.releaseRuns['release.yml'] = [{ ...release('completed'), conclusion: 'success' }]))
        await call('queue_merge', { pr: 78, owner: 'tester' })
        await until((x) => stateOf(x, 78) === 'merged', 'the second merge')
        expect(queueOnDisk().runnerHoldSince).toBeUndefined()
      })
    })
  })

  it('batches a pull request again, with no push, when its batch was dropped because it was a draft for a while (#2098)', async () => {
    const second = ghRun('success', 1, ONE, { id: 951, head_branch: 'queue/batch-2', event: 'workflow_dispatch', check_suite_id: 6001 })
    const going = [suiteCheck('full tier', null, 60000, 6000), suiteCheck('verify', null, 60001, 6000)]
    runtime(tieredState({ on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun(null)] }, checks: { [ONE]: going } } } }), TIERS)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'ci', 'the batch running')
    await until(() => batchesOnDisk()[0]?.ci?.runs?.length > 0, "the batch's run read")
    expect(batchesOnDisk()[0].ci).toEqual({ runs: [{ id: 950, status: expect.any(String) }], pending: ['verify', 'windows tests'] })
    patchGh((st) => (st.prs['77'] = ghPr(77, { isDraft: true, mergeStateStatus: 'DRAFT' })))
    await until(() => batchesOnDisk()[0]?.state === 'dropped', 'the batch dropped')
    patchGh((st) => {
      st.prs['77'] = ghPr(77)
      st.on['dispatch:queue/batch-2'] = { runs: { [ONE]: [second] }, checks: { [ONE]: fullChecks(6001) } }
    })
    await until((x) => stateOf(x) === 'merged' && batchesOnDisk()[1]?.state === 'done', 'the merge')
    expect(batchesOnDisk().map((b) => [b.members.map((m: any) => m.pr), b.state])).toEqual([
      [[77], 'dropped'],
      [[77], 'done'],
    ])
    expect(notices().filter((e) => e.kind === 'attention' && String(e.text).includes('batch of one'))).toEqual([])
  })

  it('batches a pull request again too when it was a draft for a while as its batch waited to land (#2098)', async () => {
    const second = ghRun('success', 1, ONE, { id: 951, head_branch: 'queue/batch-2', event: 'workflow_dispatch', check_suite_id: 6001 })
    runtime(tieredState({ prs: { '77': ghPr(77, { mergeStateStatus: 'UNKNOWN' }) } }), TIERS)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'landing', 'the batch waiting to land')
    patchGh((st) => (st.prs['77'] = ghPr(77, { isDraft: true, mergeStateStatus: 'DRAFT' })))
    await until(() => batchesOnDisk()[0]?.state === 'stopped', 'the batch stopped')
    patchGh((st) => {
      st.prs['77'] = ghPr(77)
      st.on['dispatch:queue/batch-2'] = { runs: { [ONE]: [second] }, checks: { [ONE]: fullChecks(6001) } }
    })
    await until((x) => stateOf(x) === 'merged' && batchesOnDisk()[1]?.state === 'done', 'the merge')
    expect(notices().filter((e) => e.kind === 'attention' && String(e.text).includes('batch of one'))).toEqual([])
  })

  it('lands a pull request whose own run was the quick tier through a batch of one, never from that run', async () => {
    runtime(tieredState(), TIERS)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'merged', 'the merge')
    await until(() => batchesOnDisk()[0]?.state === 'done', 'the batch to end')
    expect(writes().map(short2)).toEqual(['branch queue/batch-1', `merge-into ${SHA}`, 'dispatch queue/batch-1', `status ${SHA}`, 'merge 77', 'delete feat/b77', 'delete queue/batch-1'])
    expect(writes().find((w) => w[0] === 'status')).toEqual(['status', SHA, 'success', 'merge-queue', 'Passed the full tier of CI in queue/batch-1'])
    expect(notices().map((e) => e.text)).toEqual(['Merge queue: merged #77 (feat(apps): change 77) as abcdef1, "feat(apps): change 77 (#77)". Tested in batch queue/batch-1 with nothing else, in the full tier.'])
  })

  describe('a squash subject over 72 characters (#1593)', () => {
    const LONG = `feat(apps): ${'x'.repeat(55)}`
    const FITS = `feat(apps): ${'x'.repeat(54)}`
    const queued = (extra: Record<string, unknown> = {}) => ({
      repo: R,
      pr: 77,
      lowers: [],
      owner: 'tester',
      author: 'tester',
      state: 'ci',
      title: FITS,
      queuedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      reruns: {},
      ...extra,
    })

    it('puts no batch together with it: attention subject at its poll, and once the title fits it lands through a batch, with no new push', async () => {
      seedQueue([queued()])
      runtime(tieredState({ prs: { '77': ghPr(77, { title: LONG }) } }), TIERS)
      await until((x) => stateOf(x) === 'attention', 'attention')
      expect(queueOnDisk().items[0].reason).toMatchObject({ kind: 'subject' })
      expect(Date.parse(queueOnDisk().items[0].attentionAt)).toBeGreaterThan(0)
      expect(notices().map((e) => e.text).join(' ')).toContain('the squash subject "' + LONG + ' (#77)" is 73 characters, over 72')
      await morePolls(3)
      expect(writes()).toEqual([])
      expect(batchesOnDisk()).toEqual([])
      patchGh((st) => (st.prs['77'] = ghPr(77, { title: FITS })))
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(writes().map(short2)).toContain('branch queue/batch-1')
      expect(writes().map(short2)).toContain('merge 77')
      expect(gh().prs['77'].headRefOid).toBe(SHA)
    })

    it('makes no batch of it while its quick tier still runs, as it is a candidate then (a batch made and dropped every tick before)', async () => {
      const going = [ghCheck('full tier', 'skipped', 10), ghCheck('verify', null, 11), ghCheck('windows tests', null, 12)]
      seedQueue([queued()])
      runtime(tieredState({ prs: { '77': ghPr(77, { title: LONG }) }, checks: { [SHA]: going }, runs: { [SHA]: [ghRun(null)] } }), TIERS)
      await until((x) => stateOf(x) === 'attention', 'attention')
      expect(queueOnDisk().items[0].reason).toMatchObject({ kind: 'subject' })
      await morePolls(3)
      expect(queueOnDisk().batchSeq).toBe(0)
      expect(batchesOnDisk()).toEqual([])
      expect(writes()).toEqual([])
    })

    it('sends a member back at the batch build when its title was edited after the poll that made it a candidate', async () => {
      seedQueue([queued({ head: SHA, ci: { head: SHA, verdict: 'quick', runs: [{ id: 900, status: 'completed' }], batchable: true } })])
      runtime(tieredState({ prs: { '77': ghPr(77, { title: LONG }) } }), TIERS)
      await until((x) => stateOf(x) === 'attention', 'attention')
      expect(queueOnDisk().items[0].reason).toMatchObject({ kind: 'subject' })
      expect(writes().map(short2).filter((w) => w.startsWith('branch') || w.startsWith('dispatch'))).toEqual([])
      expect(gh().dispatched ?? []).toEqual([])
    })

    it('refuses to queue a pull request whose squash subject is over 72 characters, with nothing queued and nothing written', async () => {
      runtime(tieredState({ prs: { '77': ghPr(77, { title: LONG }) } }), TIERS)
      const r = await call('queue_merge', { pr: 77, owner: 'tester' })
      expect(r.isError).toBe(true)
      expect(r.data).toMatchObject({ queued: false, kind: 'subject', subject: true })
      expect(r.text).toContain(`Not queued: the squash subject "${LONG} (#77)" is 73 characters, over 72. Shorten the title.`)
      expect(itemsOnDisk()).toEqual([])
      expect(writes()).toEqual([])
      patchGh((st) => (st.prs['77'] = ghPr(77, { title: FITS })))
      expect((await call('queue_merge', { pr: 77, owner: 'tester' })).isError).toBe(false)
    })

    it('does not call another refusal subject when the title is only one of the reasons', async () => {
      runtime(tieredState({ prs: { '77': ghPr(77, { title: LONG, isDraft: true }) } }), TIERS)
      const r = await call('queue_merge', { pr: 77, owner: 'tester' })
      expect(r.data).toMatchObject({ queued: false, kind: 'refused', subject: true })
      expect(r.text).toContain('is a draft')
      expect(r.text).toContain('is 73 characters, over 72')
      expect(itemsOnDisk()).toEqual([])
    })

    it("judges a stack's top, whose title is the squash subject, and not its lowers", async () => {
      runtime(tieredState({ prs: { '76': ghPr(76, { title: LONG }), '77': ghPr(77, { title: FITS, baseRefName: 'feat/b76' }) } }), TIERS)
      expect((await call('queue_merge', { pr: 77, lowers: [76], owner: 'tester' })).isError).toBe(false)
      await call('unqueue', { pr: 77 })
      patchGh((st) => (st.prs['77'] = ghPr(77, { title: LONG, baseRefName: 'feat/b76' })))
      const top = await call('queue_merge', { pr: 77, lowers: [76], owner: 'tester' })
      expect(top.data).toMatchObject({ queued: false, kind: 'subject' })
    })
  })

  it('lands a batch member GitHub calls UNSTABLE because of a cancelled duplicate of its own run on its head', async () => {
    const at = '2026-10-17T08:01:00Z'
    const own = [ghCheck('full tier', 'skipped', 10, at), ghCheck('verify', 'success', 11, at), ghCheck('windows tests', 'success', 12, at)]
    const dup = [{ ...ghCheck('verify', 'cancelled', 21, '2026-10-17T08:00:30Z'), check_suite: { id: 5001 } }, { ...ghCheck('windows tests', 'cancelled', 22, '2026-10-17T08:00:30Z'), check_suite: { id: 5001 } }]
    runtime(
      tieredState({
        prs: { '77': ghPr(77, { mergeStateStatus: 'UNSTABLE' }) },
        runs: {
          [SHA]: [ghRun('success', 1, SHA, { id: 900, workflow_id: 7, check_suite_id: 5000 }), ghRun('cancelled', 1, SHA, { id: 901, workflow_id: 7, check_suite_id: 5001 })],
        },
        checks: { [SHA]: [...own, ...dup] },
      }),
      TIERS,
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'merged', 'the merge')
    expect(writes().map(short2)).toContain('merge 77')
    expect(writes().filter((w) => w[0].startsWith('rerun'))).toEqual([])
  })

  it("lands a batch member GitHub calls UNSTABLE because a duplicate run failed a job its twin passed (#1346)", async () => {
    const own = [ghCheck('full tier', 'skipped', 10, '2026-10-17T08:00:00Z'), ghCheck('verify', 'success', 11, '2026-10-17T08:00:00Z'), ghCheck('windows tests', 'success', 12, '2026-10-17T08:20:00Z')]
    const dup = [
      { ...ghCheck('full tier', 'skipped', 20, '2026-10-17T08:00:00Z'), check_suite: { id: 5001 } },
      { ...ghCheck('verify', 'success', 21, '2026-10-17T08:00:00Z'), check_suite: { id: 5001 } },
      { ...ghCheck('windows tests', 'failure', 22, '2026-10-17T08:05:00Z'), check_suite: { id: 5001 } },
    ]
    runtime(
      tieredState({
        prs: { '77': ghPr(77, { mergeStateStatus: 'UNSTABLE' }) },
        runs: {
          [SHA]: [ghRun('success', 2, SHA, { id: 900, workflow_id: 7, check_suite_id: 5000 }), ghRun('failure', 1, SHA, { id: 901, workflow_id: 7, check_suite_id: 5001 })],
        },
        checks: { [SHA]: [...own, ...dup] },
      }),
      TIERS,
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'merged', 'the merge')
    expect(writes().map(short2)).toContain('merge 77')
  })

  it('batches four ready pull requests in one run, its quick run still going or finished, cancels what still runs, and lands them in order', async () => {
    const H = (n: number) => `${n}`.repeat(40).slice(0, 40)
    const quickOf = (n: number, going: boolean) => [
      suiteCheck('full tier', 'skipped', n * 10, 5000 + n),
      suiteCheck('verify', 'success', n * 10 + 1, 5000 + n),
      suiteCheck('windows tests', going ? null : 'success', n * 10 + 2, 5000 + n),
    ]
    const own = (n: number, going: boolean) => ownRun(n, H(n), 900 + n, 5000 + n, going ? null : 'success', 1)
    const going = (n: number) => ({ ...own(n, true), status: 'in_progress' })
    const prs = [77, 78, 79, 80, 81]
    const full = (suite: number) => [suiteCheck('full tier', 'success', suite * 10, suite), suiteCheck('verify', 'success', suite * 10 + 1, suite), suiteCheck('windows tests', 'success', suite * 10 + 2, suite)]
    const batchRunOf = (k: number, head: string) => ghRun('success', 1, head, { id: 950 + k, head_branch: `queue/batch-${k}`, event: 'workflow_dispatch', check_suite_id: 6000 + k })
    runtime(
      ghState({
        prs: Object.fromEntries(prs.map((n) => [String(n), ghPr(n, { headRefOid: H(n), mergeStateStatus: n === 78 ? 'UNSTABLE' : 'CLEAN' })])),
        runs: Object.fromEntries(prs.map((n) => [H(n), [n === 78 ? going(n) : own(n, false)]])),
        checks: Object.fromEntries(prs.map((n) => [H(n), quickOf(n, n === 78)])),
        on: {
          'cancel:978': { runs: { [H(78)]: [{ ...own(78, false), conclusion: 'cancelled' }] }, checks: { [H(78)]: quickOf(78, false).map((c) => (c.name === 'windows tests' ? { ...c, conclusion: 'cancelled' } : c)) } },
          'dispatch:queue/batch-1': { runs: { [`batch-${H(80)}`]: [batchRunOf(1, `batch-${H(80)}`)] }, checks: { [`batch-${H(80)}`]: full(6001) } },
        },
      }),
      { ...TIERS, PROJECT_BOARD_QUEUE_BATCH_MIN: '4' },
    )
    for (const n of prs) await call('queue_merge', { pr: n, owner: 'tester' })
    await until(() => batchesOnDisk()[0]?.state === 'done', 'the batch to land')
    const order = writes().map(short2)
    expect(order.slice(0, 7)).toEqual(['branch queue/batch-1', `merge-into ${H(77)}`, `merge-into ${H(78)}`, `merge-into ${H(79)}`, `merge-into ${H(80)}`, 'dispatch queue/batch-1', 'cancel 978'])
    expect(order.filter((w) => w.startsWith('merge ')).map((w) => w.slice(6))).toEqual(['77', '78', '79', '80'])
    expect(batchesOnDisk().map((b) => [b.members.map((m: any) => m.pr), b.state])).toEqual([[[77, 78, 79, 80], 'done']])
    expect(['waiting', 'ci']).toContain(queueOnDisk().items.find((i: any) => i.pr === 81).state)
    expect(queueOnDisk().items.find((i: any) => i.pr === 81).batch).toBeUndefined()
    expect(order.filter((w) => w.startsWith('rerun'))).toEqual([])
  })

  it('bisects a red batch: the half that passes lands, the pull request that fails alone gets attention at once, nothing rerun', async () => {
    const H = (n: number) => `${n}`.repeat(40).slice(0, 40)
    const quickOf = (n: number) => [suiteCheck('full tier', 'skipped', n * 10, 5000 + n), suiteCheck('verify', 'success', n * 10 + 1, 5000 + n), suiteCheck('windows tests', 'success', n * 10 + 2, 5000 + n)]
    const runOf = (k: number, head: string, conclusion: string) => ghRun(conclusion, 1, head, { id: 950 + k, head_branch: `queue/batch-${k}`, event: 'workflow_dispatch', check_suite_id: 6000 + k })
    const ran = (k: number, last: number, ok: boolean) => ({
      runs: { [`batch-${H(last)}`]: [runOf(k, `batch-${H(last)}`, ok ? 'success' : 'failure')] },
      checks: { [`batch-${H(last)}`]: fullChecks(6000 + k, ok ? 'success' : 'failure') },
    })
    runtime(
      ghState({
        prs: { '77': ghPr(77, { headRefOid: H(77) }), '78': ghPr(78, { headRefOid: H(78) }) },
        runs: { [H(77)]: [ownRun(77, H(77), 977, 5077, 'success')], [H(78)]: [ownRun(78, H(78), 978, 5078, 'success')] },
        checks: { [H(77)]: quickOf(77), [H(78)]: quickOf(78) },
        logs: { '60032': 'FAIL e2e window.spec.ts > opens the window\nError: expected 1 window, got 0' },
        on: { 'dispatch:queue/batch-1': ran(1, 78, false), 'dispatch:queue/batch-2': ran(2, 77, true), 'dispatch:queue/batch-3': ran(3, 78, false) },
      }),
      { ...TIERS, PROJECT_BOARD_QUEUE_BATCH_MIN: '2' },
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'attention', '#77 to land and #78 to need attention')
    expect(batchesOnDisk().map((b) => [b.members.map((m: any) => m.pr), b.state])).toEqual([
      [[77, 78], 'failed'],
      [[77], 'done'],
      [[78], 'failed'],
    ])
    const order = writes().map(short2)
    expect(order.filter((w) => w.startsWith('merge ') || w.startsWith('rerun'))).toEqual(['merge 77'])
    const told = notices().filter((e) => e.kind === 'attention')
    expect(told).toHaveLength(1)
    expect(told[0]!.text).toContain('#78 failed alone in batch queue/batch-3')
    expect(told[0]!.text).toContain('"windows tests" (job 60032) failed at batch-7 with a test or build failure')
    expect(told[0]!.text).toContain('First failure: FAIL e2e window.spec.ts > opens the window')
    await morePolls(4)
    expect(batchesOnDisk()).toHaveLength(3)
    expect(notices().filter((e) => e.kind === 'attention')).toHaveLength(1)
  })

  it('lands nothing when the batch of one fails, and tells the session why', async () => {
    runtime(
      tieredState({
        on: {
          'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun('failure')] }, checks: { [ONE]: fullChecks(6000, 'failure') } },
        },
        logs: { '60002': 'FAIL e2e full.spec.ts > the full tier\nError: expected the window' },
      }),
      TIERS,
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'attention', 'attention')
    await morePolls(4)
    const q = await call('merge_queue', { all: true })
    expect(q.data.queue[0].reason).toMatchObject({ kind: 'failed', job: { name: 'windows tests', id: '60002' } })
    expect(notices()).toHaveLength(1)
    expect(notices()[0]!.text).toContain('#77 failed alone in batch queue/batch-1, a run of the full tier on main at main0: "windows tests" (job 60002) failed at batch-c with a test or build failure')
    expect(notices()[0]!.text).toContain('First failure: FAIL e2e full.spec.ts > the full tier')
    expect(writes().map(short2)).toEqual(['branch queue/batch-1', `merge-into ${SHA}`, 'dispatch queue/batch-1', 'delete queue/batch-1'])
    expect(batchesOnDisk()).toHaveLength(1)
  })

  describe('a pull request green on its own full run (#3063)', () => {
    const onMain = (status: string) => ({ compare: { [`main...${SHA}`]: status } })
    const THROUGH_A_BATCH = ['branch queue/batch-1', `merge-into ${SHA}`, 'dispatch queue/batch-1', `status ${SHA}`, 'merge 77']

    it.each([
      ['ahead', 'behind'],
      ['identical', 'diverged'],
    ])('lands directly when its head contains the newest main (GitHub says %s), and through a batch when not (%s)', async (contains, lacks) => {
      const compare = { [`main...${SHA}`]: lacks, [`main...${SHA2}`]: contains }
      runtime(
        tieredState({ prs: { '77': ghPr(77), '78': ghPr(78, { headRefOid: SHA2 }) }, runs: { [SHA]: [ghRun('success')], [SHA2]: [ghRun('success', 1, SHA2, { id: 990, head_branch: 'feat/b78' })] }, checks: { [SHA]: fullChecks(5000), [SHA2]: fullChecks(5000) }, compare }),
        TIERS,
      )
      await call('queue_merge', { pr: 77, owner: 'tester' })
      await call('queue_merge', { pr: 78, owner: 'tester' })
      await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'merged', 'both merges')
      const written = writes().map(short2)
      expect(written).not.toContain(`merge-into ${SHA2}`)
      expect(written).toEqual(expect.arrayContaining(['merge 78', ...THROUGH_A_BATCH]))
      expect(written.indexOf('merge 77')).toBeGreaterThan(written.indexOf(`status ${SHA}`))
      expect(notices().map((e) => e.kind)).toEqual(['merged', 'merged'])
    })

    it("goes through a batch as a stack's top too, once its base is moved, and closes the lower", async () => {
      runtime(
        tieredState({
          prs: { '76': ghPr(76, { headRefName: 'feat/low', headRefOid: SHA2, isDraft: true }), '77': ghPr(77, { baseRefName: 'feat/low' }) },
          checks: { [SHA]: fullChecks(5000) },
          ...onMain('diverged'),
        }),
        TIERS,
      )
      await call('queue_merge', { pr: 77, lowers: [76], owner: 'tester' })
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(writes().map(short2)).toEqual(expect.arrayContaining(['base 77', ...THROUGH_A_BATCH, 'close 76']))
    })

    it.each([
      ['batches are off', {}, NO_BATCH],
      ["a fork's pull request", { isCrossRepository: true }, TIERS],
    ])('asks for a rebase when the queue cannot batch it (%s), and lands it once its head contains the newest main', async (why, extra, env) => {
      runtime(tieredState({ prs: { '77': ghPr(77, extra) }, checks: { [SHA]: fullChecks(5000) }, ...onMain('diverged') }), env)
      await call('queue_merge', { pr: 77, owner: 'tester' })
      const q = await until((x) => stateOf(x) === 'attention', 'attention')
      expect(q.queue[0].reason.kind).toBe('behind')
      expect(q.queue[0].reason.text).toContain(`the queue cannot batch it (${why}). Rebase it onto main and push`)
      for (const mergeStateStatus of ['UNKNOWN', 'CLEAN', 'UNKNOWN', 'CLEAN']) {
        patchGh((st) => Object.assign(st.prs['77'], { mergeStateStatus }))
        await morePolls(2)
      }
      expect(writes()).toEqual([])
      expect(notices()).toHaveLength(1)
      patchGh((st) => Object.assign(st, onMain('ahead')))
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(batchesOnDisk()).toEqual([])
    })
  })

  it.each([
    ['before', '2026-10-17T07:00:00Z', 'merged'],
    ['after', '2026-10-17T09:00:00Z', 'attention'],
  ])("lands a stack's top from its batch over a lower that failed %s the batch's run, or stops for it", async (_when, failedAt, state) => {
    runtime(
      tieredState({
        prs: { '76': ghPr(76, { headRefName: 'feat/low', headRefOid: SHA2, isDraft: true }), '77': ghPr(77) },
        runs: { [SHA]: [ghRun('success')], [SHA2]: [ghRun('failure', 1, SHA2, { id: 990, head_branch: 'feat/low', created_at: failedAt })] },
        compare: { [`${SHA2}...${SHA}`]: 'ahead' },
        on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun('success')] }, checks: { [ONE]: fullChecks(6000) } } },
      }),
      TIERS,
    )
    await call('queue_merge', { pr: 77, lowers: [76], owner: 'tester' })
    const q = await until((x) => stateOf(x) === state, state)
    if (state === 'merged') expect(writes().map(short2)).toContain('close 76')
    else {
      expect(q.queue[0].reason.kind).toBe('lower-failed')
      expect(writes().map(short2)).not.toContain('merge 77')
    }
  })

  it('lands after the fast tier (#1259): the batch asks for the quick tier and lands from it, its full tier skipped', async () => {
    runtime(tieredState({ on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun('success')] }, checks: { [ONE]: fullChecks(6000, 'success', 'skipped') } } } }), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'merged', 'the merge')
    expect(gh().dispatched).toEqual([{ ref: 'queue/batch-1', inputs: { tier: 'quick', skip_passed: 'true' } }])
    expect(writes().map(short2)).toContain('merge 77')
  })

  const FULL_WORKFLOW = [
    'jobs:',
    '  changes:',
    '    name: changes',
    '  full-tier:',
    '    name: full tier',
    '  verify:',
    '    name: verify',
    '  verify-tests:',
    '    name: verify (vitest ${{ matrix.shard }}/${{ matrix.shards }})',
    '    strategy:',
    '      matrix:',
    '        shards: [3]',
    '        shard: [1, 2, 3]',
    '  windows-unit-1:',
    '    name: windows tests (vitest 1/2)',
    '  windows-unit-2:',
    '    name: windows tests (vitest 2/2)',
    '  keeper:',
    '    name: keeper e2e',
    '  host-remote:',
    '    name: host tests, remote Node',
    '',
  ].join('\n')
  const realQuick = (suite: number, verify = 'success') => [
    suiteCheck('changes', 'success', suite * 10 + 5, suite),
    suiteCheck('full tier', 'skipped', suite * 10, suite),
    suiteCheck('verify', verify, suite * 10 + 1, suite),
    ...[1, 2, 3].map((i) => suiteCheck(`verify (vitest ${i}/3)`, 'success', suite * 100 + 50 + i, suite)),
    suiteCheck('windows tests (vitest 1/2)', 'success', suite * 10 + 2, suite),
    suiteCheck('windows tests (vitest 2/2)', 'success', suite * 10 + 3, suite),
    suiteCheck('macos tests', 'success', suite * 10 + 4, suite),
  ]

  it("lands a batch whose quick run passed while the full tier's jobs never reported, under ci.landTier quick", async () => {
    runtime(
      tieredState({ workflow: FULL_WORKFLOW, on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun('success')] }, checks: { [ONE]: realQuick(6000) } } } }),
      REAL_QUICK,
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'merged', 'the merge')
    expect(writes().map(short2)).toContain('merge 77')
    expect(notices().filter((e) => e.kind === 'attention')).toEqual([])
  })

  it('lands a quick batch run only with the full tier check reported as skipped, and every run concluded well', () => {
    const checks = (rows: Row[]) => evaluateChecks({ required: ['full tier', 'verify', 'windows tests', 'keeper e2e'], reported: rows })
    const quickRows = [check('full tier', 'skipped'), check('verify', 'success'), check('windows tests', 'success')]
    const ok = [{ status: 'completed', conclusion: 'success' }]
    const named = ['verify', 'windows tests']
    expect(quickLanded(checks(quickRows), ok, 'full tier', named)).toBe(true)
    expect(quickLanded(checks(quickRows.slice(1)), ok, 'full tier', named)).toBe(false)
    expect(quickLanded(checks(quickRows), [{ status: 'completed', conclusion: 'failure' }], 'full tier', named)).toBe(false)
    expect(quickLanded(checks([check('full tier', 'skipped'), check('verify', 'failure'), check('windows tests', 'success')]), ok, 'full tier', named)).toBe(false)
    expect(quickLanded(checks(quickRows), [{ status: 'in_progress', conclusion: null }], 'full tier', named)).toBe(false)
    expect(quickLanded(checks(quickRows), ok, 'full tier', [])).toBe(false)
  })

  it("lands a quick batch run only when each of the quick tier's named checks reported and succeeded", () => {
    const required = ['changes', 'full tier', 'verify', 'windows tests (vitest 1/2)', 'windows tests (vitest 2/2)', 'linux-x64', 'e2e (webkit 1/5)', 'keeper e2e']
    const named = ['changes', 'verify', 'windows tests (vitest *)']
    const ok = [{ status: 'completed', conclusion: 'success' }]
    const all = [check('changes', 'success'), check('full tier', 'skipped'), check('verify', 'success'), check('windows tests (vitest 1/2)', 'success'), check('windows tests (vitest 2/2)', 'success')]
    const lands = (rows: Row[]) => quickLanded(evaluateChecks({ required, reported: rows }), ok, 'full tier', named)
    expect(lands(all)).toBe(true)
    expect(lands(all.filter((c) => c.name !== 'verify'))).toBe(false)
    expect(lands(all.filter((c) => c.name !== 'windows tests (vitest 2/2)'))).toBe(false)
    expect(lands([check('changes', 'success'), check('full tier', 'skipped')])).toBe(false)
    expect(lands(all.map((c) => (c.name === 'verify' ? check('verify', 'skipped') : c)))).toBe(false)
  })

  it("lands nothing from a batch whose quick run failed, the full tier's jobs unreported as well", async () => {
    runtime(
      tieredState({ workflow: FULL_WORKFLOW, on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun('failure')] }, checks: { [ONE]: realQuick(6000, 'failure') } } } }),
      REAL_QUICK,
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'attention', 'attention')
    expect(writes().map(short2)).not.toContain('merge 77')
  })

  it('refuses to start landing after the fast tier with no quick check named (an empty ci.quickChecks)', async () => {
    runtime(tieredState(), { ...REAL_QUICK, PROJECT_BOARD_CI_QUICK_CHECKS: '[]' })
    await expect(call('merge_queue')).rejects.toThrow(/ci\.quickChecks must name the quick tier/)
  })

  it('still lands nothing from a red batch on the fast tier', async () => {
    runtime(tieredState({ on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun('failure')] }, checks: { [ONE]: fullChecks(6000, 'failure', 'skipped') } } } }), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'attention', 'attention')
    expect(writes().map(short2)).not.toContain('merge 77')
  })

  it('lands nothing from a batch whose run did not run the full tier', async () => {
    runtime(tieredState({ on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [oneRun('success')] }, checks: { [ONE]: fullChecks(6000, 'success', 'skipped') } } } }), TIERS)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'attention', 'attention')
    expect(notices().at(-1)!.text).toContain('passed without running the full tier')
    expect(writes().map(short2)).not.toContain('merge 77')
    expect(batchesOnDisk().map((b) => b.state)).toEqual(['dropped'])
  })

  it('lands a full run on its own head with batches off, and tells the session about a fork it cannot batch', async () => {
    runtime(
      tieredState({
        prs: {
          '77': ghPr(77, { headRefName: 'feat/unbatched', title: 'feat(x): unbatched' }),
          '78': ghPr(78, { headRefOid: B, isCrossRepository: true }),
        },
        runs: { [SHA]: [ghRun('success')], [B]: [ownRun(78, B, 902, 5002, 'success')] },
        checks: { [SHA]: fullChecks(5000), [B]: quickChecks().map((c) => ({ ...c, check_suite: { id: 5002 } })) },
      }),
      NO_BATCH,
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'tester' })
    await until((x) => stateOf(x, 77) === 'merged' && stateOf(x, 78) === 'attention', 'the full run to land and the fork to need attention')
    expect(writes().map(short2)).toEqual(['merge 77', 'delete feat/unbatched'])
    expect(batchesOnDisk()).toEqual([])
    expect(notices().find((e) => e.text.includes('#78'))!.text).toContain("ran only the quick tier of CI")
  })
})

describe('the merge queue batches a pull request again when main moved under its batch (#1548)', { timeout: 240_000 * SLOW }, () => {
  const fullChecks = (suite: number) => [suiteCheck('full tier', 'success', suite * 10, suite), suiteCheck('verify', 'success', suite * 10 + 1, suite), suiteCheck('windows tests', 'success', suite * 10 + 2, suite), suiteCheck('macos tests', 'success', suite * 10 + 3, suite)]
  const told = () => notices().filter((e) => e.kind === 'attention')

  it('tests the members not landed again together, in a new batch, when main moved after the first landed', async () => {
    const H = (n: number) => `${n}`.repeat(40).slice(0, 40)
    const quickOf = (n: number) => [suiteCheck('full tier', 'skipped', n * 10, 5000 + n), suiteCheck('verify', 'success', n * 10 + 1, 5000 + n), suiteCheck('windows tests', 'success', n * 10 + 2, 5000 + n)]
    const batchRunOf = (k: number, head: string) => ghRun('success', 1, head, { id: 950 + k, head_branch: `queue/batch-${k}`, event: 'workflow_dispatch', check_suite_id: 6000 + k })
    const last = `batch-${H(79)}`
    runtime(
      ghState({
        mainDrift: [77],
        prs: { '77': ghPr(77, { headRefOid: H(77) }), '78': ghPr(78, { headRefOid: H(78) }), '79': ghPr(79, { headRefOid: H(79) }) },
        runs: { [H(77)]: [ownRun(77, H(77), 977, 5077, 'success')], [H(78)]: [ownRun(78, H(78), 978, 5078, 'success')], [H(79)]: [ownRun(79, H(79), 979, 5079, 'success')] },
        checks: { [H(77)]: quickOf(77), [H(78)]: quickOf(78), [H(79)]: quickOf(79) },
        on: {
          'dispatch:queue/batch-1': { runs: { [last]: [batchRunOf(1, last)] }, checks: { [last]: fullChecks(6001) } },
          'dispatch:queue/batch-2': { runs: { [last]: [batchRunOf(2, last)] }, checks: { [last]: fullChecks(6002) } },
        },
      }),
      { ...TIERS, PROJECT_BOARD_QUEUE_BATCH_MIN: '3' },
    )
    for (const n of [77, 78, 79]) await call('queue_merge', { pr: n, owner: 'tester' })
    await until((x) => [77, 78, 79].every((n) => stateOf(x, n) === 'merged'), 'all three to land')
    await until(() => batchesOnDisk()[1]?.state === 'done', 'the second batch to end')
    expect(batchesOnDisk().map((b) => [b.members.map((m: any) => m.pr), b.state])).toEqual([
      [[77, 78, 79], 'stopped'],
      [[78, 79], 'done'],
    ])
    expect(told()).toEqual([])
    expect(queueOnDisk().items.map((i: any) => [i.pr, i.alone ?? null, i.batchless ?? null])).toEqual([
      [77, null, null],
      [78, null, null],
      [79, null, null],
    ])
    expect(writes().map(short2).filter((w) => w.startsWith('merge ')).map((w) => w.slice(6))).toEqual(['77', '78', '79'])
    const order = writes().map(short2)
    expect(order.indexOf('delete queue/batch-1')).toBeGreaterThan(-1)
    expect(order.indexOf('delete queue/batch-1')).toBeLessThan(order.indexOf('branch queue/batch-2'))
  })
})

describe('the merge queue lands every batch after the checks its files can affect (#2729)', { timeout: 240_000 * SLOW }, () => {
  const ONE = `batch-${SHA}`
  const reports = (suite: number) => [
    suiteCheck('changes', 'success', suite * 10 + 5, suite),
    suiteCheck('full tier', 'skipped', suite * 10, suite),
    suiteCheck('verify', 'success', suite * 10 + 1, suite),
    ...[1, 2, 3].map((i) => suiteCheck(`verify (vitest ${i}/3)`, 'success', suite * 100 + 50 + i, suite)),
    suiteCheck('windows tests (vitest 1/2)', 'success', suite * 10 + 2, suite),
    suiteCheck('windows tests (vitest 2/2)', 'success', suite * 10 + 3, suite),
    suiteCheck('macos tests', 'success', suite * 10 + 4, suite),
  ]
  const batchRun = (conclusion: string | null) => ghRun(conclusion, 1, ONE, { id: 950, head_branch: 'queue/batch-1', event: 'workflow_dispatch', check_suite_id: 6000 })
  const state = (reported: any[]) =>
    ghState({
      checks: { [SHA]: [ghCheck('full tier', 'skipped', 10), ghCheck('verify', 'success', 11), ghCheck('windows tests (vitest 1/2)', 'success', 12)] },
      on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [batchRun('success')] }, checks: { [ONE]: reported } } },
    })

  it('starts a batch as the quick tier and lands it from that run, saying the tier it ran', async () => {
    runtime(state(reports(6000)), REAL_QUICK)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'merged', 'the merge')
    expect(gh().dispatched).toEqual([{ ref: 'queue/batch-1', inputs: { tier: 'quick', skip_passed: 'true' } }])
    expect(batchesOnDisk()[0]).toMatchObject({ tier: 'quick' })
    expect(batchesOnDisk()[0].tierWhy).toBeUndefined()
    expect(batchEvents().some((t) => t.includes('CI started on batch-c, to run the fast tier.'))).toBe(true)
    expect(notices()[0]!.text).toContain('Tested in batch queue/batch-1 with nothing else, in the fast tier.')
  })
})

describe('a batch that ran no job lands from the full run its note names, and from nothing else (#3034)', { timeout: 240_000 * SLOW }, () => {
  const ONE = `batch-${SHA}`
  const FULL = 'd'.repeat(40)
  const NAMES = ['changes', 'full tier', 'verify', 'windows tests']
  const WORKFLOW_NAMES = ['jobs:', ...NAMES.flatMap((n) => [`  ${n.replace(' ', '-')}:`, `    name: ${n}`]), ''].join('\n')
  const NOTE = 'Ran no job: run 880 on feat/b77 passed the full tier on this exact tree.'
  const skipped = NAMES.map((n, i) => suiteCheck(n, n === 'changes' ? 'success' : 'skipped', 60_001 + i, 6000))
  const fullRun = (over: Record<string, unknown> = {}) => ({
    ...ghRun('success', 1, FULL, { id: 880, event: 'workflow_dispatch', check_suite_id: 5880, created_at: '2026-10-17T06:00:00Z', html_url: `https://github.com/${R}/actions/runs/880` }),
    path: '.github/workflows/build.yml',
    head_repository: { full_name: R },
    head_commit: { tree_id: `tree-${SHA}` },
    ...over,
  })
  const skippedState = ({ named = {}, tier = 'success', verify = 'success', note = NOTE, ...patch }: { named?: Record<string, unknown>; tier?: string; verify?: string; note?: string | null } & Gh = {}) =>
    ghState({
      workflow: WORKFLOW_NAMES,
      checks: { [SHA]: [ghCheck('changes', 'success', 9), ghCheck('full tier', 'skipped', 10), ghCheck('verify', 'success', 11), ghCheck('windows tests', 'success', 12)], [FULL]: NAMES.map((n, i) => suiteCheck(n, n === 'full tier' ? tier : n === 'verify' ? verify : 'success', 58_801 + i, 5880)) },
      runs: { [SHA]: [ghRun('success')], [FULL]: [fullRun(named)] },
      namedRuns: { 880: fullRun(named) },
      annotations: { 60001: note === null ? [] : [{ message: note }] },
      on: { 'dispatch:queue/batch-1': { runs: { [ONE]: [ghRun('success', 1, ONE, { id: 950, head_branch: 'queue/batch-1', event: 'workflow_dispatch', check_suite_id: 6000 })] }, checks: { [ONE]: skipped } } },
      ...patch,
    })
  const statuses = () => writes().filter((w) => w[0] === 'status')

  it('lands, and names the run it stands on in the queue, the status, the log and the message', async () => {
    runtime(skippedState(), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const q = await until((x) => stateOf(x) === 'merged' && x.batches[0]?.state === 'done', 'the merge')
    expect(q.batches[0]).toMatchObject({ tier: 'full', standsOn: 880, run: { id: 880, url: `https://github.com/${R}/actions/runs/880` } })
    expect(statuses()).toEqual([['status', SHA, 'success', 'merge-queue', 'Passed the full tier, in run 880 on the same tree as queue/batch-1']])
    expect(batchEvents()).toContain('Batch queue/batch-1 ran no job: run 880 on feat/b77 passed the full tier on the same tree; landing #77 in that order, each as its own squash.')
    expect(notices()[0]!.text).toContain('Tested in batch queue/batch-1 with nothing else, in the full tier, in run 880 on the same tree.')
  })

  it.each([
    ['a run on another tree', { named: { head_commit: { tree_id: 'tree-other' } } }],
    ['a failed run', { named: { conclusion: 'failure' } }],
    ['a run that is going again', { named: { status: 'in_progress', conclusion: null } }],
    ['a run of another workflow', { named: { path: '.github/workflows/release.yml' } }],
    ['a run of another repository', { named: { head_repository: { full_name: 'someone/fork' } } }],
    ['a run nobody started by hand', { named: { event: 'pull_request' } }],
    ['a run that is gone', { namedRuns: {} }],
    ['a run of the quick tier', { tier: 'skipped' }],
    ['a run with a check that did not pass', { verify: 'failure' }],
  ])('lands nothing when the note names %s, and tells the session', async (_, state) => {
    runtime(skippedState(state), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const q = await until((x) => stateOf(x) === 'attention', 'attention')
    expect(q.batches[0]).toMatchObject({ state: 'dropped', standsOn: null })
    expect(q.queue[0].reason.text).toContain("its run ran no job because of run 880, and that run does not stand for the batch's tree")
    expect(q.queue[0].reason.text).not.toContain('tier and ended')
    expect(statuses()).toEqual([])
    expect(writes().map(short2)).not.toContain('merge 77')
  })

  const NAMELESS = 'its run ran no job, and its changes job names no run it stands on. Nothing lands from it.'

  it('lands nothing when the note names no run, though every check counts as passed', async () => {
    runtime(skippedState({ note: null }), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const q = await until((x) => stateOf(x) === 'attention', 'attention')
    expect(q.queue[0].reason.text).toContain(NAMELESS)
    expect(q.queue[0].reason.text).not.toContain('tier and ended')
    expect(writes().map(short2)).not.toContain('merge 77')
  })

  it('waits for a note while the shards a skipped run never reports are missing, then says the note was what it lacked', async () => {
    const sharded = `${WORKFLOW_NAMES}  shards:\n    name: verify (vitest 1/1)\n`
    runtime(skippedState({ note: null, workflow: sharded }), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until(() => !!batchesOnDisk()[0]?.missingSince, 'the wait for the missing check')
    expect(writes().map(short2)).not.toContain('delete queue/batch-1')
    await rt!.dispose({ awaitTree: true })
    forgetApp()
    const waited = queueOnDisk()
    waited.batches[0].missingSince = '2026-10-17T06:00:00.000Z'
    writeFileSync(queueFile(), JSON.stringify(waited))
    runtime(undefined, FAST_LAND)
    const q = await until((x) => stateOf(x) === 'attention', 'attention')
    expect(q.queue[0].reason.text).toContain(NAMELESS)
    expect(q.queue[0].reason.text).not.toMatch(/tier and ended|Fix the workflow/)
    expect(writes().map(short2)).not.toContain('merge 77')
  })

  it('lands a pull request that removes a job, which the run on its own tree cannot report', async () => {
    runtime(skippedState({ workflow: `${WORKFLOW_NAMES}  old:\n    name: old job\n`, workflowAt: { [ONE]: WORKFLOW_NAMES } }), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const q = await until((x) => ['done', 'dropped'].includes(x.batches[0]?.state), 'the end of the batch')
    expect(q.batches[0]).toMatchObject({ state: 'done', standsOn: 880 })
    expect(writes().map(short2)).toContain('merge 77')
  })

  it('lands no pull request that removes a job ci.quickChecks names, as a batch that ran its jobs would not', async () => {
    const base = skippedState()
    const without = WORKFLOW_NAMES.replace('  verify:\n    name: verify\n', '')
    expect(without).not.toBe(WORKFLOW_NAMES)
    runtime(skippedState({ workflowAt: { [ONE]: without }, checks: { ...base.checks, [FULL]: base.checks[FULL].filter((c: { name: string }) => c.name !== 'verify') } }), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const q = await until((x) => ['merged', 'attention'].includes(stateOf(x)), 'the end of the pull request')
    expect(q.batches[0]).toMatchObject({ state: 'dropped', standsOn: null })
    expect(q.queue[0].reason.text).toContain('a check ci.quickChecks names did not pass in it')
    expect(writes().map(short2)).not.toContain('merge 77')
  })

  it.each([
    ['before', '2026-10-17T05:00:00Z', 'merged'],
    ['after', '2026-10-17T07:00:00Z', 'attention'],
  ])("lands a stack's top over a lower that failed %s the run it stands on, or stops for it: the batch tested nothing later", async (_when, failedAt, state) => {
    const base = skippedState()
    runtime(
      skippedState({
        prs: { '76': ghPr(76, { headRefName: 'feat/low', headRefOid: SHA2, isDraft: true }), '77': ghPr(77) },
        runs: { ...base.runs, [SHA2]: [ghRun('failure', 1, SHA2, { id: 990, head_branch: 'feat/low', created_at: failedAt })] },
        compare: { [`${SHA2}...${SHA}`]: 'ahead' },
      }),
      FAST_LAND,
    )
    await call('queue_merge', { pr: 77, lowers: [76], owner: 'tester' })
    const q = await until((x) => stateOf(x) === state, state)
    if (state === 'merged') expect(q.batches[0]).toMatchObject({ standsOn: 880 })
    else {
      expect(q.queue[0].reason.kind).toBe('lower-failed')
      expect(writes().map(short2)).not.toContain('merge 77')
    }
  })

  it('reads the note again when GitHub does not answer, and lands from it then', async () => {
    runtime(skippedState({ notesFail: 1 }), FAST_LAND)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const q = await until((x) => stateOf(x) === 'merged', 'the merge')
    expect(gh().notesFail).toBe(0)
    expect(q.batches).toHaveLength(1)
    expect(q.batches[0]).toMatchObject({ standsOn: 880 })
  })

  it('knows a run that ran no job by GitHub\'s own list of its checks, and no other', () => {
    const listed = JSON.parse(readFileSync(new URL('./fixtures/skipped-push-run-checks.json', import.meta.url), 'utf8')) as Row[]
    const passed = [{ status: 'completed', conclusion: 'success' }]
    const seen = (rows: Row[], runs = passed) => ranNoJob(evaluateChecks({ required: ['changes', 'full tier', 'verify', 'verify (vitest 1/3)'], reported: rows }), runs)
    const but = (name: string, change: Partial<Row>) => listed.map((r) => (r.name === name ? { ...r, ...change } : r))
    expect(seen(listed)).toBe(true)
    expect(seen(but('verify', { conclusion: 'success' }))).toBe(false)
    expect(seen(but('verify', { status: 'in_progress', conclusion: null }))).toBe(false)
    expect(seen(but('changes', { conclusion: 'failure' }))).toBe(false)
    expect(seen(listed.filter((r) => r.name !== 'changes'))).toBe(false)
    expect(seen(listed, [{ status: 'in_progress', conclusion: null as unknown as string }])).toBe(false)
    expect(seen(listed, [])).toBe(false)
  })
})

describe("the merge queue keeps its messages until their owner acknowledges them (#1351)", { timeout: 90_000 * SLOW }, () => {
  function mailbox() {
    const q = emptyQueue()
    const at = (m: number) => new Date(NOW + m * 60_000).toISOString()
    pushEvent(q, { repo: R, pr: 77, owner: 'tester' }, { kind: 'attention', text: '#77 needs attention: dirty.', notify: true, at: at(0) })
    pushEvent(q, { repo: R, pr: 78, owner: 'tester' }, { kind: 'merged', text: 'merged #78.', notify: true, at: at(1) })
    pushEvent(q, { repo: R, pr: 79, owner: 'other' }, { kind: 'attention', text: '#79 needs attention: failed.', notify: true, at: at(2) })
    pushEvent(q, { repo: R, pr: 80, owner: 'tester' }, { kind: 'queued', text: '#80 queued.', at: at(3) })
    return q
  }
  const seqs = (list: { seq: number }[]) => list.map((e) => e.seq)

  it('keeps a message that needs attention unacknowledged for its owner, however far a watch has read, until it is acknowledged', () => {
    const q = mailbox()
    pushEvent(q, { repo: R, pr: 81, owner: 'tester' }, { kind: 'attention', text: '#81 needs attention: dirty.', notify: true, at: new Date(NOW).toISOString() })
    expect(seqs(unacked(q, 'tester'))).toEqual([1, 5])
    expect(watchState(q, { owner: 'tester', after: 5 }).news).toEqual([])
    expect(seqs(unacked(q, 'tester'))).toEqual([1, 5])
    expect(watchStart(q, 'tester')).toBe(0)
    expect(seqs(watchState(q, { owner: 'tester', after: watchStart(q, 'tester') }).news)).toEqual([1, 2, 5])
    expect(acknowledge(q, 'tester', { seqs: [1], at: 'x' })).toBe(1)
    expect(seqs(unacked(q, 'tester'))).toEqual([5])
    expect(acknowledge(q, 'tester', { upTo: 9, at: 'x' })).toBe(1)
    expect(unacked(q, 'tester')).toEqual([])
    expect(seqs(unacked(q, 'other'))).toEqual([3])
    expect(seqs(watchState(q, { owner: 'tester', after: 0 }).news)).toEqual([2])
    expect(watchStart(q, 'tester')).toBe(q.seq)
  })

  it('counts a landing or another message for information as acknowledged once posted, and never lists it', () => {
    const q = mailbox()
    expect(seqs(unacked(q))).toEqual([1, 3])
    expect(seqs(watchState(q, { owner: 'tester', after: 0 }).news)).toEqual([1, 2])
    for (const e of q.events) Object.assign(e, { told: true, toldAt: new Date(NOW).toISOString() })
    expect(seqs(watchState(q, { owner: 'tester', after: 0 }).news)).toEqual([1])
    expect(seqs(unacked(q))).toEqual([1, 3])
    expect(noticeText(q.events[0])).toBe(`#77 needs attention: dirty.\nAck it with the board app's ack tool once handled: ack({ owner: "tester", seqs: [1] }) (merge_queue lists what is unacknowledged).`)
    expect(noticeText(q.events[1])).toBe('merged #78.')
  })

  it('acknowledges nothing for an empty or blank owner, rather than every owner\'s', () => {
    const q = mailbox()
    for (const owner of ['', ' ', '\t']) expect(acknowledge(q, owner, { upTo: 99, at: 'x' })).toBe(0)
    expect(seqs(unacked(q))).toEqual([1, 3])
  })

  it('posts a message that needs attention again once, when it is still unacknowledged 30 minutes after it was posted', () => {
    const q = mailbox()
    const told = (seq: number, m: number) => Object.assign(q.events.find((e: { seq: number }) => e.seq === seq), { told: true, toldAt: new Date(NOW + m * 60_000).toISOString() })
    expect(dueReposts(q, NOW + 120 * 60_000)).toEqual([])
    told(1, 0)
    told(3, 60)
    expect(dueReposts(q, NOW + 29 * 60_000)).toEqual([])
    expect(seqs(dueReposts(q, NOW + 61 * 60_000))).toEqual([1])
    markReposted(q, 1, 'x')
    expect(dueReposts(q, NOW + 89 * 60_000)).toEqual([])
    expect(seqs(dueReposts(q, NOW + 91 * 60_000))).toEqual([3])
    acknowledge(q, 'other', { seqs: [3], at: 'x' })
    expect(dueReposts(q, NOW + 120 * 60_000)).toEqual([])
  })

  it('counts what a queue file from before acknowledging already said as acknowledged, and keeps new ones', () => {
    const old = mailbox() as Record<string, unknown> & { events: Record<string, unknown>[] }
    delete old.acksFrom
    Object.assign(old.events[0]!, { told: true, toldAt: new Date(NOW).toISOString() })
    const q = normalize(JSON.parse(JSON.stringify(old)))
    expect(unacked(q)).toEqual([])
    expect(dueReposts(q, NOW + 120 * 60_000)).toEqual([])
    expect(watchStart(q, 'tester')).toBe(q.seq)
    pushEvent(q, { repo: R, pr: 81, owner: 'tester' }, { kind: 'attention', text: '#81 needs attention.', notify: true, at: new Date(NOW).toISOString() })
    expect(seqs(unacked(normalize(JSON.parse(JSON.stringify(q))), 'tester'))).toEqual([5])
  })

  it('keeps no message that has no owner to acknowledge it', () => {
    const q = mailbox()
    pushEvent(q, { repo: R, pr: 81, owner: null }, { kind: 'attention', text: '#81 needs attention.', notify: true, at: new Date(NOW).toISOString() })
    expect(seqs(unacked(q))).toEqual([1, 3])
    expect(watchStart(q)).toBe(0)
  })

  it('lists them first in merge_queue for their owner, acks them with ack, and posts one again into its session once', async () => {
    runtime(ghState({ prs: { '77': ghPr(77, { mergeStateStatus: 'DIRTY' }) } }), { PROJECT_BOARD_QUEUE_REPOST_MS: '400', PROJECT_BOARD_QUEUE_TELL_RETRY_MS: '1' })
    const told: string[] = []
    rt!.attachBrokerHost(fakeBrokerHost({ appNotice: async (_sessionId, text) => void told.push(text) }))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'attention', 'attention')
    await until(() => told.length >= 2, 'the repost')
    await polls(11)
    expect(told).toHaveLength(2)
    expect(told[0]).toMatch(/needs attention: conflict\.[\s\S]*Ack it with the board app's ack tool once handled: ack\(\{ owner: "tester", seqs: \[\d+\] \}\)/)
    expect(told[1]).toMatch(/^Merge queue: still not acknowledged after \d+ minutes: Merge queue: #77/)
    const listed = await call('merge_queue', { owner: 'tester' })
    expect(listed.text.split('\n')[1]).toMatch(/^1 message not acknowledged by tester; act on each, then ack\(\{ owner, seqs \}\)/)
    expect(listed.data.unacked).toHaveLength(1)
    const seq = listed.data.unacked[0].seq
    expect((await call('merge_queue', { owner: 'someone else' })).data.unacked).toEqual([])
    expect((await call('merge_queue', {})).text.split('\n')[1]).toBe('1 message not acknowledged, for tester (1); merge_queue({ owner }) lists them.')
    const blank = await call('ack', { owner: ' ', upTo: 999 })
    expect(blank.isError).toBe(true)
    expect(blank.text).toBe('Nothing acknowledged: give the owner you queued with.')
    expect((await call('merge_queue', { owner: 'tester' })).data.unacked).toHaveLength(1)
    const acked = await call('ack', { owner: 'tester', seqs: [seq] })
    expect(acked.text).toBe('Acknowledged 1 message for tester; 0 still not acknowledged.')
    expect((await call('merge_queue', { owner: 'tester' })).data.unacked).toEqual([])
  })

  it('tries a repost Centralu did not take again, as a first post, and records it posted only once it is', async () => {
    runtime(ghState({ prs: { '77': ghPr(77, { mergeStateStatus: 'DIRTY' }) } }), { PROJECT_BOARD_QUEUE_REPOST_MS: '400', PROJECT_BOARD_QUEUE_TELL_RETRY_MS: '1' })
    const told: string[] = []
    let refused = 0
    rt!.attachBrokerHost(
      fakeBrokerHost({
        appNotice: async (_sessionId, text) => {
          if (text.startsWith('Merge queue: still not acknowledged') && refused < 2) {
            refused += 1
            throw new Error('Centralu is restarting')
          }
          told.push(text)
        },
      }),
    )
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until(() => told.length >= 2, 'the repost, taken on the third try')
    expect(refused).toBe(2)
    expect(told[1]).toMatch(/^Merge queue: still not acknowledged after \d+ minutes: /)
    await until(() => Boolean(notices().find((e) => e.kind === 'attention')?.repostedAt), 'the repost recorded')
    expect(notices().find((e) => e.kind === 'attention')?.reposted).toBeUndefined()
  })

  it('replays what was not acknowledged to a watch restarted with no --after, and not once acknowledged', async () => {
    runtime(ghState({ prs: { '77': ghPr(77, { mergeStateStatus: 'DIRTY' }) } }), IDLE_SERVER)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const dir = queueFile().replace(/[\\/]merge-queue\.json$/, '')
    const first = await watch(['watch', '--data', dir, '--owner', 'tester'])
    expect(first.code).toBe(3)
    const again = await watch(['watch', '--data', dir, '--owner', 'tester', '--minutes', '0.05'])
    expect(again.code).toBe(3)
    expect(again.out).toMatch(/^Merge queue: #77 \(feat\(apps\): change 77\) needs attention: conflict\./)
    const seq = (await call('merge_queue', { owner: 'tester' })).data.unacked[0].seq
    await call('ack', { owner: 'tester', seqs: [seq] })
    await rt!.dispose()
    forgetApp()
    const quiet = await watch(['watch', '--data', dir, '--owner', 'tester', '--minutes', '0.02'])
    expect(quiet.code).toBe(6)
    expect(quiet.out).not.toContain('needs attention')
  })
})

describe('the merge queue does by itself what it told a session to do by hand (#1509 item 4)', { timeout: 120_000 * SLOW }, () => {
  const dataDir = () => join(root, 'data', 'app-data', 'p1', 'project-board')
  const seedOpened = (opened: Record<string, unknown>) => {
    mkdirSync(dataDir(), { recursive: true })
    writeFileSync(join(dataDir(), 'opened-prs.json'), JSON.stringify(opened))
  }
  const item = (extra: Record<string, unknown> = {}) => ({
    repo: R,
    pr: 77,
    lowers: [],
    owner: 'tester',
    author: 'tester',
    notice: 'addr-tester',
    state: 'ci',
    title: 'feat(apps): change 77',
    queuedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    reruns: {},
    ...extra,
  })
  const events = () => queueOnDisk().events as { kind: string; notify: boolean; text: string; to?: string }[]
  const dirty = () => ghState({ prs: { '77': ghPr(77, { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' }) } })
  const opened = (notice: string, draft = false) => ({ [`${R}#77`]: { notice, draft, at: new Date().toISOString() } })

  describe('a conflict it cannot fix goes to the author session', () => {
    it('posts it into the author session itself when that session opened the pull request through open_pr, and tells the queuing session it did', async () => {
      seedQueue([item({ author: 'writer' })])
      seedOpened(opened('addr-writer'))
      runtime(dirty())
      await until((x) => stateOf(x) === 'attention', 'the hand-off')
      const attention = events().filter((e) => e.kind === 'attention')
      expect(attention).toHaveLength(1)
      expect(attention[0]!.to).toBe('addr-tester')
      expect(attention[0]!.text).toContain('Author session: the session that opened it (queue_merge named writer as its author). The queue is posting this into it itself, so relay it only if it does not answer: "Merge main into feat/b77 and push again')
      expect(attention[0]!.text).not.toContain('Relay this to it')
      const posted = events().filter((e) => e.kind === 'handoff')
      expect(posted).toHaveLength(1)
      expect(posted[0]).toMatchObject({ notify: true, to: 'addr-writer', owner: null })
      expect(posted[0]!.text).toBe('Merge queue: #77 (feat(apps): change 77) is your pull request and it conflicts with main: Merge main into feat/b77 and push again; conflicted files: not known (GitHub says it conflicts).')
      await morePolls()
      expect(events().filter((e) => e.kind === 'handoff')).toHaveLength(1)
      expect(JSON.stringify((await call('merge_queue', { all: true })).data)).not.toContain('addr-')
    })

    it('says so, and posts nothing else, when the queuing session is the one that opened it', async () => {
      seedQueue([item()])
      seedOpened(opened('addr-tester'))
      runtime(dirty())
      await until((x) => stateOf(x) === 'attention', 'the hand-off')
      expect(events().filter((e) => e.kind === 'handoff')).toEqual([])
      const attention = events().find((e) => e.kind === 'attention')!
      expect(attention.text).toContain('#77 is your own pull request (author session: tester): fix it in this session: "Merge main into feat/b77')
    })

    it('says the same when no author was named at queue time, and the event names the session it went to', async () => {
      seedQueue([item({ author: null })])
      seedOpened(opened('addr-tester'))
      runtime(dirty())
      await until((x) => stateOf(x) === 'attention', 'the hand-off')
      const attention = events().find((e) => e.kind === 'attention')!
      expect(attention.text).toContain('#77 is your own pull request: fix it in this session: "Merge main into feat/b77')
      expect(attention.text).not.toContain('No author session is recorded')
      expect(events().find((e) => e.kind === 'conflict' && e.text.includes('handed to'))!.text).toContain('conflict handed to the session that queued it, its author')
    })

    it('still asks the queuing session to relay it when the author never called this app, so the queue has no address for it', async () => {
      seedQueue([item({ author: 'writer' })])
      runtime(dirty())
      await until((x) => stateOf(x) === 'attention', 'the hand-off')
      expect(events().filter((e) => e.kind === 'handoff')).toEqual([])
      expect(events().find((e) => e.kind === 'attention')!.text).toContain('Author session: writer. Relay this to it (it has not called this app, so the queue has no address to post to)')
    })
  })

  describe('a draft', () => {
    it('is marked ready by the queue when the session that queued it opened it through open_pr as a draft, and lands when green', async () => {
      seedQueue([item()])
      seedOpened(opened('addr-tester', true))
      runtime(ghState({ prs: { '77': ghPr(77, { isDraft: true, mergeStateStatus: 'DRAFT' }) } }))
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(writes().map((w) => w[0])).toEqual(['ready', 'merge', 'delete'])
      expect(events().find((e) => e.kind === 'action')!.text).toContain('was opened as a draft by the session queuing it; the queue marked it ready for review')
    })

    it.each([
      ['it was ready once since, and a person turned it back into a draft to hold it', { [`${R}#77`]: { notice: 'addr-tester', draft: true, readied: true, at: new Date().toISOString() } }, {}],
      ['another session opened it', opened('addr-someone-else', true), {}],
      ['it was opened ready and a person (or open_pr, for a stack) made it a draft since', opened('addr-tester', false), {}],
      ['a pull request is stacked on its branch: it is a stack lower', opened('addr-tester', true), { basedOn: { 'feat/b77': [{ number: 78 }] } }],
      ['the app did not open it', {}, {}],
    ])('is left to its session when %s: a draft may be a hold', async (_why, record, more) => {
      seedQueue([item()])
      seedOpened(record)
      runtime(ghState({ prs: { '77': ghPr(77, { isDraft: true, mergeStateStatus: 'DRAFT' }) }, ...more }))
      const q = await until((x) => stateOf(x) === 'attention', 'attention')
      expect(q.queue[0].reason.kind).toBe('draft')
      expect(events().filter((e) => e.kind === 'attention' && e.notify).map((e) => e.text)).toEqual([expect.stringContaining('#77 is a draft, and the queue never merges a draft')])
      await morePolls()
      expect(writes()).toEqual([])
    })
  })

  describe('a draft, remembered once it was ready', () => {
    const recordOf = () => JSON.parse(readFileSync(join(dataDir(), 'opened-prs.json'), 'utf8'))[`${R}#77`]

    it('is written down when the queue marks it ready, so a person who turns it back into a draft is not undone', async () => {
      seedQueue([item()])
      seedOpened(opened('addr-tester', true))
      runtime(ghState({ prs: { '77': ghPr(77, { isDraft: true, mergeStateStatus: 'DRAFT' }) } }))
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(writes().map((w) => w[0])).toEqual(['ready', 'merge', 'delete'])
      expect(recordOf()).toMatchObject({ notice: 'addr-tester', draft: true, readied: true })
    })

    it('is written down when it is seen ready without the queue (the session marked it itself)', async () => {
      seedQueue([item()])
      seedOpened(opened('addr-tester', true))
      runtime(ghState())
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(writes().map((w) => w[0])).toEqual(['merge', 'delete'])
      expect(recordOf()).toMatchObject({ notice: 'addr-tester', draft: true, readied: true })
    })

    it('is not written for a pull request that was opened ready: there is nothing to hold', async () => {
      seedQueue([item()])
      seedOpened(opened('addr-tester', false))
      runtime(ghState())
      await until((x) => stateOf(x) === 'merged', 'the merge')
      expect(recordOf().readied).toBeUndefined()
    })
  })

  describe('a pull request the queue cannot batch', () => {
    const quick = [ghCheck('full tier', 'skipped', 10), ghCheck('verify', 'success', 11), ghCheck('windows tests', 'success', 12)]
    const unbatched = (extra: Record<string, unknown> = {}) =>
      ghState({
        prs: { '77': ghPr(77, { headRefName: 'feat/unbatched', title: 'feat(x): unbatched', ...extra }) },
        checks: { [SHA]: quick },
        runs: { [SHA]: [ghRun('success')] },
      })

    it('has the full tier started on its branch, once, when it passed only the quick tier', async () => {
      seedQueue([item({ title: 'feat(x): unbatched' })])
      runtime(unbatched(), NO_BATCH)
      await until(() => writes().some((w) => w[0] === 'dispatch'), 'the dispatch')
      await morePolls()
      expect(writes().filter((w) => w[0] === 'dispatch')).toEqual([['dispatch', 'feat/unbatched']])
      expect(gh().dispatched).toEqual([{ ref: 'feat/unbatched', inputs: null }])
      const calls = ghCalls()
      const read = calls.findIndex((a) => a.join(' ').includes('/commits/feat%2Funbatched'))
      expect(read).toBeGreaterThanOrEqual(0)
      expect(read).toBeLessThan(calls.findIndex((a) => a.join(' ').includes('/dispatches')))
      expect(events().find((e) => e.kind === 'action')!.text).toContain('started the full tier on feat/unbatched')
      expect(queueOnDisk().items[0].fullDispatch).toMatchObject({ head: SHA })
    })

    it('writes the dispatch down before asking for it, so a call the network cuts off is not repeated into a second run', async () => {
      seedQueue([item({ title: 'feat(x): unbatched' })])
      runtime(
        ghState({
          prs: { '77': ghPr(77, { headRefName: 'feat/unbatched', title: 'feat(x): unbatched' }) },
          checks: { [SHA]: quick },
          runs: { [SHA]: [ghRun('success')] },
          dispatchError: 'dial tcp: lookup api.github.com: no such host',
        }),
        NO_BATCH,
      )
      await until(() => queueOnDisk().pause?.kind === 'network', 'the pause')
      expect(queueOnDisk().items[0].fullDispatch).toMatchObject({ head: SHA })
      expect(queueOnDisk().items[0].fullDispatch.refused).toBeUndefined()
    })

    it("does not run a fork's branch here: it still asks its session", async () => {
      seedQueue([item()])
      runtime(unbatched({ isCrossRepository: true }), NO_BATCH)
      await until((x) => stateOf(x) === 'attention', 'attention')
      expect(writes()).toEqual([])
      expect(queueOnDisk().items[0].reason.kind).toBe('full-tier')
    })
  })

  describe('a stack top whose lower merged', () => {
    function restackable({ lowerMerged = true }: { lowerMerged?: boolean } = {}) {
      const { origin, work } = githubStandIn(root)
      const commit = (file: string, text: string, message: string) => {
        writeFileSync(join(work, file), text)
        g(work, 'add', file)
        g(work, 'commit', '-q', '-m', message)
        return g(work, 'rev-parse', 'HEAD')
      }
      commit('a.txt', 'a\n', 'base')
      g(work, 'checkout', '-q', '-b', 'low')
      const low = commit('b.txt', '1\n', 'low 1')
      g(work, 'checkout', '-q', '-b', 'up')
      const up = commit('c.txt', 'u\n', 'up 1')
      g(work, 'checkout', '-q', 'main')
      g(work, 'merge', '-q', '--squash', 'low')
      g(work, 'commit', '-q', '-m', 'low (#76)')
      const squash = g(work, 'rev-parse', 'HEAD')
      g(work, 'push', '-q', 'origin', 'main', 'low', 'up', `${low}:refs/pull/76/head`)
      g(work, 'checkout', '-q', '-b', 'mine', squash)
      return { work, origin, low, up, squash, lowerMerged }
    }
    const stackState = (s: ReturnType<typeof restackable>) =>
      ghState({
        prs: {
          '76': ghPr(76, { headRefName: 'low', headRefOid: s.low, state: s.lowerMerged ? 'MERGED' : 'OPEN', mergeCommit: s.lowerMerged ? { oid: s.squash } : null }),
          '77': ghPr(77, { headRefName: 'up', headRefOid: s.up, baseRefName: 'low', mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' }),
        },
      })
    const stackRuntime = (s: ReturnType<typeof restackable>) => {
      mkdirSync(appTmp(), { recursive: true })
      const tmp = { TMPDIR: appTmp(), TEMP: appTmp(), TMP: appTmp() }
      return runtime(stackState(s), { PROJECT_BOARD_QUEUE_CHECKOUT: s.work, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'no-gitconfig'), ...tmp }, gitWrapper(fake.bin))
    }

    it("is restacked onto the lower one's merge commit and pushed with a lease, as rebase_stack would, with nobody told to run it", async () => {
      const s = restackable()
      seedQueue([item()])
      stackRuntime(s)
      await until(() => events().some((e) => e.kind === 'conflict'), 'the restack')
      const pushed = g(s.work, '--git-dir', s.origin, 'rev-parse', 'refs/heads/up')
      expect(pushed).not.toBe(s.up)
      expect(g(s.work, '--git-dir', s.origin, 'rev-parse', `${pushed}^`)).toBe(s.squash)
      expect(g(s.work, '--git-dir', s.origin, 'show', `${pushed}:c.txt`)).toBe('u')
      expect(writes().map((w) => w[0])).toContain('base')
      const step = events().find((e) => e.kind === 'conflict')!
      expect(step.text).toContain('restacked onto the merge commit of the pull request under it, as rebase_stack would')
      expect(events().filter((e) => e.kind === 'attention')).toEqual([])
      expect(g(s.work, 'branch', '--show-current')).toBe('mine')
    })

    it('lands the head it restacked onto a head with the pre-pr status without asking for the status again (#1886)', async () => {
      const s = restackable()
      seedQueue([item()])
      stackRuntime(s)
      await until(() => events().some((e) => e.kind === 'conflict'), 'the restack')
      const pushed = g(s.work, '--git-dir', s.origin, 'rev-parse', 'refs/heads/up')
      patchGh((st) => {
        st.noPrePr = [pushed]
        Object.assign(st.prs['77'], { headRefOid: pushed, baseRefName: 'main', mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE' })
        st.checks[pushed] = green('2026-10-17T09:00:00Z')
        st.runs[pushed] = [ghRun('success', 1, pushed)]
      })
      await until((x) => stateOf(x) === 'merged', 'the restacked head to land')
      expect(events().filter((e) => e.kind === 'attention')).toEqual([])
      expect(itemsOnDisk()[0].prePrHead).toBe(pushed)
    })

    it('hands it to its author as before when the pull request under it has not merged', async () => {
      const s = restackable({ lowerMerged: false })
      seedQueue([item({ author: 'writer' })])
      stackRuntime(s)
      const q = await until((x) => stateOf(x) === 'attention', 'the hand-off')
      expect(g(s.work, '--git-dir', s.origin, 'rev-parse', 'refs/heads/up')).toBe(s.up)
      expect(q.queue[0].reason.kind).toBe('conflict')
      expect(q.queue[0].reason.text).toContain('Restacking it was tried and refused')
    })

    it("pushes with a lease on the head it read, in a checkout whose own record of the branch is old (a single-branch clone's)", async () => {
      const s = restackable()
      g(s.work, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
      g(s.work, 'update-ref', 'refs/remotes/origin/up', s.low)
      seedQueue([item()])
      stackRuntime(s)
      await until(() => events().some((e) => e.kind === 'conflict'), 'the restack')
      const pushed = g(s.work, '--git-dir', s.origin, 'rev-parse', 'refs/heads/up')
      expect(pushed).not.toBe(s.up)
      expect(g(s.work, '--git-dir', s.origin, 'rev-parse', `${pushed}^`)).toBe(s.squash)
      expect(events().filter((e) => e.kind === 'attention')).toEqual([])
    })

    it('does not overwrite a push that lands after the queue read the branch: the lease refuses it and the author is told', async () => {
      const s = restackable()
      const hook = join(s.work, '.git', 'hooks', 'pre-push')
      const slash = (p: string) => p.replace(/\\/g, '/')
      writeFileSync(hook, `#!/bin/sh\ngit --git-dir="${slash(s.origin)}" update-ref refs/heads/up ${s.low}\ngit update-ref refs/remotes/origin/up ${s.low}\n`, { mode: 0o755 })
      seedQueue([item({ author: 'writer' })])
      stackRuntime(s)
      const q = await until((x) => stateOf(x) === 'attention', 'the hand-off')
      expect(g(s.work, '--git-dir', s.origin, 'rev-parse', 'refs/heads/up')).toBe(s.low)
      expect(q.queue[0].reason.kind).toBe('conflict')
      expect(q.queue[0].reason.text).toContain('Pushing up failed')
    })

    it('does not hand a restack to its author when the remote cannot be reached: the network pauses the queue, as any lost network does', async () => {
      const s = restackable()
      g(s.work, 'config', '--replace-all', `url.http://127.0.0.1:9/gone.git.insteadOf`, 'https://github.com/ijun17/centralu.git')
      g(s.work, 'config', '--unset-all', `url.${s.origin}.insteadOf`)
      seedQueue([item({ author: 'writer' })])
      stackRuntime(s)
      await until(() => queueOnDisk().pause?.kind === 'network', 'the pause')
      const it = queueOnDisk().items[0]
      expect(it.state).not.toBe('attention')
      expect(it.lastError).toContain('could not reach the remote while restacking')
      expect(events().filter((e) => e.kind === 'attention' || e.kind === 'handoff')).toEqual([])
    })
  })
})

