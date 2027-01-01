import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SLOW } from './test-timing.js'
import { ghCheck, ghPr, ghRun, ghState, IDLE_SERVER, runtime, call, gh, ghCalls, patchGh, until, stateOf, polls, SHA, filesNamed, root } from './project-board-queue.test-helpers.js'

const STATUSES = { PROJECT_BOARD_STATUSES: 'on' }
const statusOf = (n: number) => (gh().board as { number: number; status: string | null }[]).find((i) => i.number === n)?.status
const pending = () => ({ checks: { [SHA]: [ghCheck('verify', null, 11)] }, runs: { [SHA]: [ghRun(null)] } })

describe('the board follows the work of its own tools (#2899)', { timeout: 60_000 * SLOW }, () => {
  it('files an issue onto the board as Ready, or as Needs decision with the proposal label, and closes one into Done', async () => {
    runtime(ghState({ board: [{ number: 40, state: 'OPEN', status: 'In progress' }] }), STATUSES)
    const filed = await call('file_issue', { title: 'A thing to build', body: 'It is missing.' })
    expect(filed.isError, filed.text).toBe(false)
    expect(filed.text).toBe('Filed #501 "A thing to build": https://github.com/ijun17/centralu/issues/501\nBoard: #501 added Status (none) → Ready.')
    expect(statusOf(501)).toBe('Ready')
    await call('file_issue', { title: 'A thing to decide', body: 'Which one?', labels: ['proposal'] })
    expect(statusOf(502)).toBe('Needs decision')
    const closed = await call('close_issue', { item: 40, comment: 'Built in #41.' })
    expect(closed.isError, closed.text).toBe(false)
    expect(closed.text).toContain('Board: #40 Status In progress → Done')
    expect(statusOf(40)).toBe('Done')
  })

  it('moves what a queued pull request closes to In review, and back to where it was when it leaves the queue unmerged', async () => {
    runtime(ghState({ ...pending(), board: [{ number: 956, state: 'OPEN', status: 'In progress' }] }), { ...IDLE_SERVER, ...STATUSES })
    const queued = await call('queue_merge', { pr: 77, owner: 'tester' })
    expect(queued.text).toContain('Board: #956 Status In progress → In review')
    expect(statusOf(956)).toBe('In review')
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const out = await call('unqueue', { pr: 77 })
    expect(out.text).toBe('Took #77 out of the merge queue. Board: #956 Status In review → In progress.')
    expect(statusOf(956)).toBe('In progress')
    await call('queue_merge', { pr: 77, owner: 'tester' })
    patchGh((st) => (st.board[0].status = 'On hold'))
    expect((await call('unqueue', { pr: 77 })).text).toBe('Took #77 out of the merge queue; nothing on GitHub changed.')
    expect(statusOf(956)).toBe('On hold')
  })

  it('leaves an archived issue where it is when closing it', async () => {
    runtime(ghState({ board: [{ number: 40, state: 'OPEN', status: 'In progress', archived: true }] }), STATUSES)
    const closed = await call('close_issue', { item: 40, comment: 'Built in #41.' })
    expect(closed.text).toContain('Board: #40 is archived on the board: left as it is.')
    expect(gh().board).toEqual([{ number: 40, state: 'OPEN', status: 'In progress', archived: true }])
  })

  it('leaves an archived issue, and a closed one, where they are; moves one reopened while still Done', async () => {
    for (const [row, after] of [
      [{ state: 'CLOSED', status: 'In progress' }, 'In progress'],
      [{ state: 'OPEN', status: 'In progress', archived: true }, 'In progress'],
      [{ state: 'OPEN', status: 'Done' }, 'In review'],
    ] as const) {
      runtime(ghState({ ...pending(), board: [{ number: 956, ...row }] }), { ...IDLE_SERVER, ...STATUSES })
      await call('queue_merge', { pr: 77, owner: 'tester' })
      expect(statusOf(956)).toBe(after)
    }
  })

  it('keeps the Status from before of an issue the description closes after the first queueing', async () => {
    runtime(ghState({ ...pending(), board: [{ number: 956, state: 'OPEN', status: 'In progress' }, { number: 957, state: 'OPEN', status: 'Ready' }] }), { ...IDLE_SERVER, ...STATUSES })
    await call('queue_merge', { pr: 77, owner: 'tester' })
    patchGh((st) => (st.prs['77'].body = st.prs['77'].body.replace('Closes #956', 'Closes #956\nCloses #957')))
    await call('queue_merge', { pr: 77, owner: 'tester' })
    expect([statusOf(956), statusOf(957)]).toEqual(['In review', 'In review'])
    await call('unqueue', { pr: 77 })
    expect([statusOf(956), statusOf(957)]).toEqual(['In progress', 'Ready'])
  })

  it('moves what a pull request merged into another branch while queued closes back to where it was', async () => {
    runtime(ghState({ ...pending(), board: [{ number: 956, state: 'OPEN', status: 'In progress' }] }), STATUSES)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    expect(statusOf(956)).toBe('In review')
    patchGh((st) => Object.assign(st.prs['77'], { state: 'MERGED', baseRefName: 'feat/low', mergeCommit: { oid: SHA } }))
    await until((x) => stateOf(x) === 'merged', 'the merge')
    expect(statusOf(956)).toBe('In progress')
  })

  it('moves what a landed pull request closes to Done', async () => {
    runtime(ghState({ board: [{ number: 956, state: 'OPEN', status: 'Ready' }] }), STATUSES)
    await call('queue_merge', { pr: 77, owner: 'tester' })
    await until((x) => stateOf(x) === 'merged', 'the merge')
    expect(statusOf(956)).toBe('Done')
  })

  it('moves what a pull request closed unmerged while queued closes back to where it was', async () => {
    runtime(ghState({ ...pending(), prs: { '78': ghPr(78) }, board: [{ number: 956, state: 'OPEN', status: 'Ready' }] }), STATUSES)
    await call('queue_merge', { pr: 78, owner: 'tester' })
    expect(statusOf(956)).toBe('In review')
    patchGh((st) => (st.prs['78'].state = 'CLOSED'))
    await until((x) => stateOf(x, 78) === 'closed', 'the close')
    expect(statusOf(956)).toBe('Ready')
  })

  it('sweeps the board: open issues missing from it are added, closed ones on it go to Done; a dry run writes nothing', async () => {
    runtime(
      ghState({
        openIssues: [{ number: 10 }, { number: 11, labels: ['proposal'] }, { number: 12 }, { number: 17 }],
        board: [
          { number: 12, state: 'OPEN', status: 'In progress' },
          { number: 13, state: 'CLOSED', status: 'In review' },
          { number: 14, state: 'CLOSED', status: 'Done' },
          { number: 15, state: 'CLOSED', status: 'In review', type: 'pull' },
          { number: 16, state: 'MERGED', status: 'In review', type: 'pull' },
          { number: 17, state: 'OPEN', status: 'In progress', archived: true },
        ],
      }),
      STATUSES,
    )
    const dry = await call('sweep_board', { dryRun: true })
    expect(dry.text).toBe('2 open issue(s) to add and 2 closed item(s) to move to Done (dry run, nothing written).\n#10 not on the board: add as Ready\n#11 not on the board: add as Needs decision\n#13 closed: move to Done\n#16 closed: move to Done')
    expect(gh().writes ?? []).toEqual([])
    const r = await call('sweep_board', {})
    expect(r.isError, r.text).toBe(false)
    expect([10, 11, 12, 13, 14, 15, 16, 17].map(statusOf)).toEqual(['Ready', 'Needs decision', 'In progress', 'Done', 'Done', 'In review', 'Done', 'In progress'])
    expect((await call('sweep_board', {})).text).toBe('The board is in step: no open issue is missing from it, and every closed issue and merged pull request on it is Done.')
  })

  it("sweeps an issue of the owner or of gh's account in as Ready, and one of any other account as Needs decision", async () => {
    runtime(ghState({ viewer: 'board-bot', openIssues: [{ number: 10 }, { number: 11, by: 'board-bot' }, { number: 12, by: 'visitor' }, { number: 13, by: 'visitor', labels: ['bug'] }], board: [] }), STATUSES)
    const r = await call('sweep_board', {})
    expect(r.isError, r.text).toBe(false)
    expect([10, 11, 12, 13].map(statusOf)).toEqual(['Ready', 'Ready', 'Needs decision', 'Needs decision'])
  })

  it('sweeps once a day by itself while the app runs, not at its first start', async () => {
    runtime(ghState({ ...pending(), openIssues: [{ number: 10 }], board: [] }), { ...STATUSES, PROJECT_BOARD_QUEUE_STEP_MS: String(3_600_000) })
    await until(() => filesNamed(join(root, 'data'), 'board-sweep.json').length > 0, 'the first start on record')
    await polls(12)
    expect((await call('sweep_board', { dryRun: true })).text).toContain('#10 not on the board: add as Ready')
    await until(() => statusOf(10) === 'Ready', 'the daily sweep')
  })

  it('reads the whole board once for a move, and once more to read it back (#2921)', async () => {
    const reads = () => ghCalls().filter((a) => a.join(' ').includes('projectV2(number')).length
    runtime(ghState({ ...pending(), openIssues: [{ number: 10 }], board: [{ number: 956, state: 'OPEN', status: 'In progress' }] }), { ...IDLE_SERVER, ...STATUSES })
    for (const [tool, args] of [
      ['queue_merge', { pr: 77, owner: 'tester' }],
      ['unqueue', { pr: 77 }],
      ['sweep_board', {}],
    ] as const) {
      const before = reads()
      expect((await call(tool, args)).isError, tool).toBe(false)
      expect(reads() - before, tool).toBe(2)
    }
    expect([statusOf(956), statusOf(10)]).toEqual(['In progress', 'Ready'])
  })

  it("says in the sweep's own line that GitHub's rate limit stopped it, and names what it did not try", async () => {
    runtime(ghState({ openIssues: [], boardWritesMost: 1, board: [10, 11, 12].map((number) => ({ number, state: 'CLOSED', status: 'Ready' })) }), STATUSES)
    const r = await call('sweep_board', {})
    expect(r.data.summary).toMatch(/1 changed, 2 failed\..* Stopped: GitHub's rate limit was reached/)
    expect(r.text).toContain('Not tried after that: #12.')
    expect([10, 11, 12].map(statusOf)).toEqual(['Done', 'Ready', 'Ready'])
  })
})
