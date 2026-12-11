import { describe, expect, it } from 'vitest'
// @ts-expect-error — plain .mjs of a Centralu app
import { STALL_MS, watchStalls } from '../.centralu/apps/project-board/stall.mjs'
// @ts-expect-error — plain .mjs of a Centralu app
import { emptyQueue, enqueue } from '../.centralu/apps/project-board/queue.mjs'
// @ts-expect-error — plain .mjs of a Centralu app
import { formBatch } from '../.centralu/apps/project-board/batch.mjs'
import { SLOW } from './test-timing.js'
import { R, SHA, ghCheck, ghRun, ghState, runtime, call, notices, polls, until, stateOf } from './project-board-queue.test-helpers.js'

/*
 * No progress (#2764): an item or the running batch whose state, head and run stay the same past STALL_MS is told to its
 * queuing session and its author's, once per stall, and nothing about it changes. On a clock the test moves itself.
 */

const T0 = Date.parse('2026-12-11T00:00:00Z')
const MIN = 60_000
const ref = (_repo: string, n: number) => `#${n}`
type Ev = { kind: string; text: string; notify: boolean; to?: string; pr: number | null }

/** A queue with pull requests in CI on their own runs, queued by the orchestrator's session */
function queueOf(prs: number[]) {
  const q = emptyQueue()
  for (const pr of prs) {
    enqueue(q, { repo: R, pr, owner: 'orchestrator', notice: 'orch-address', at: new Date(T0).toISOString() }, ref)
    const it = q.items.find((i: { pr: number }) => i.pr === pr)
    Object.assign(it, { state: 'ci', head: `${pr}`.padEnd(40, 'a'), ci: { head: `${pr}`.padEnd(40, 'a'), verdict: 'pending', runs: [{ id: 900 + pr, status: 'in_progress' }], pending: ['verify'] } })
  }
  return q
}
const stalls = (q: { events: Ev[] }) => q.events.filter((e) => e.kind === 'stall')
/** Who opened each pull request through open_pr: the author's session, another than the one that queued it */
const opened = (i: { pr: number }) => ({ notice: `author-${i.pr}` })

describe('the merge queue tells a stall once (#2764)', { timeout: 60_000 * SLOW }, () => {
  it('tells no one before the limit, once after it to the queuing session and the author, then not again; a new stall after progress is told again', () => {
    const q = queueOf([7])
    const at = (m: number) => watchStalls(q, T0 + m * MIN, { ref, openedOf: opened })
    at(0)
    at(STALL_MS / MIN - 1)
    expect(stalls(q)).toEqual([])
    expect(at(STALL_MS / MIN + 1)).toBe(true)
    expect(stalls(q).map((e) => e.to)).toEqual(['orch-address', 'author-7'])
    expect(stalls(q)[0]!.text).toBe(`Merge queue: #7 has made no progress for ${STALL_MS / MIN + 1} minutes (ci at 7aaaaaa): it waits on run 907 (in_progress); required checks not finished: "verify". The queue keeps waiting and changes nothing; look at the run on GitHub (ci_status), or push again.`)
    // The state is the queue's as it was
    expect(q.items[0]).toMatchObject({ state: 'ci', reason: null })
    // Told: later ticks of the same stall tell nothing, and write nothing
    expect(at(STALL_MS / MIN + 2)).toBe(false)
    at(3 * STALL_MS / MIN)
    expect(stalls(q)).toHaveLength(2)
    // The run moved on (a rerun): the clock starts over, and the next stall is told again
    q.items[0].ci.runs = [{ id: 907, status: 'queued' }]
    const moved = 3 * STALL_MS / MIN + 1
    at(moved)
    at(moved + STALL_MS / MIN - 1)
    expect(stalls(q)).toHaveLength(2)
    at(moved + STALL_MS / MIN + 1)
    expect(stalls(q)).toHaveLength(4)
    expect(stalls(q)[2]!.text).toContain('run 907 (queued)')
  })

  it('names the last error, and leaves a failure counted toward its own limit to that limit', () => {
    const q = queueOf([7])
    Object.assign(q.items[0], { lastError: 'No network.', errors: 1 })
    watchStalls(q, T0, { ref })
    watchStalls(q, T0 + STALL_MS + MIN, { ref })
    expect(stalls(q)).toEqual([])
    // A failure that is no strike (no network): the stall is told, with it
    q.items[0].errors = 0
    watchStalls(q, T0 + STALL_MS + 2 * MIN, { ref })
    expect(stalls(q).map((e) => e.text)).toEqual([expect.stringContaining('the last poll failed: No network.')])
  })

  it("tells a running batch's stall once to each session, and not its members' or the items waiting beside it", () => {
    const q = queueOf([7, 8, 9])
    const b = formBatch(q, q.items.slice(0, 2), { at: new Date(T0).toISOString(), ref })
    Object.assign(b, { state: 'ci', head: 'b'.repeat(40), ci: { runs: [{ id: 950, status: 'in_progress' }], pending: ['windows tests'] } })
    watchStalls(q, T0, { ref, openedOf: opened })
    watchStalls(q, T0 + STALL_MS + MIN, { ref, openedOf: opened })
    // The queuing session once for both members, and each author once
    expect(stalls(q).map((e) => [e.pr, e.to])).toEqual([[7, 'orch-address'], [7, 'author-7'], [8, 'author-8']])
    expect(stalls(q)[0]!.text).toBe(`Merge queue: batch queue/batch-1 (#7, #8) has made no progress for ${STALL_MS / MIN + 1} minutes (ci at bbbbbbb): it waits on run 950 (in_progress); required checks not finished: "windows tests". The queue keeps waiting and changes nothing; look at the run on GitHub (ci_status).`)
    // #9 waits beside it: the batch is the one stuck. Once it ends, #9's own clock starts then
    b.state = 'done'
    watchStalls(q, T0 + STALL_MS + 2 * MIN, { ref, openedOf: opened })
    watchStalls(q, T0 + 2 * STALL_MS + MIN, { ref, openedOf: opened })
    expect(stalls(q).filter((e) => e.pr === 9)).toEqual([])
    watchStalls(q, T0 + 2 * STALL_MS + 3 * MIN, { ref, openedOf: opened })
    expect(stalls(q).filter((e) => e.pr === 9)).toHaveLength(2)
  })

  // Through the driver: a run that never finishes, on a clock that steps 20 minutes a poll
  it('tells a pull request whose run never finishes once, through the queue driver, and keeps it in CI', async () => {
    runtime(ghState({ checks: { [SHA]: [ghCheck('verify', null, 11)] }, runs: { [SHA]: [ghRun(null)] } }), { PROJECT_BOARD_QUEUE_STEP_MS: String(20 * 60_000) })
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until(() => notices().some((e) => e.kind === 'stall'), 'a stall told')
    await polls(6)
    const told = notices().filter((e) => e.kind === 'stall')
    expect(told).toHaveLength(1)
    expect(told[0]!.text).toMatch(/^Merge queue: #77 has made no progress for \d+ minutes \(ci at c0ffee0\): it waits on run \d+ \(in_progress\); required checks not finished: "verify", "windows tests"\./)
    expect(stateOf((await call('merge_queue', { all: true })).data)).toBe('ci')
  })
})
