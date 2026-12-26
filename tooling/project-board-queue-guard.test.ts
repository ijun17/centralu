import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitWrapper } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { SLOW } from './test-timing.js'
import { g, GIT_ENV, gitAsT, githubStandIn } from './git-fixture.test-helpers.js'
import { guardDrives, queueBusy } from '../.centralu/apps/project-board/queue-driver.mjs'
import { reachable, carried, cleanGreen, earlierFlakes, mainVerdict, nextStep, sortCommits } from '../.centralu/apps/project-board/main-guard.mjs'
import { actOnRed } from '../.centralu/apps/project-board/main-report.mjs'
import { REPO_ROOT, R, SHA, ghCheck, ghRun, ghPr, type Gh, ghState, appRef, root, rt, fake, IDLE_SERVER, NO_TIERS, FAST_LAND, runtime, call, gh, patchGh, writes, ghCalls, filesNamed, queueFile, queueOnDisk, notices, until, polls, stateOf, short2, watch, seedQueue, landed, appTmp, forgetApp } from './project-board-queue.test-helpers.js'

describe('agents find the board tool for the gh command they would type', { timeout: 60_000 * SLOW }, () => {
  it('names the gh command each tool replaces in its description, and help lists only tools that exist, the same text every time', async () => {
    runtime(ghState())
    const tools = await rt!.tools(appRef)
    const description = (name: string) => tools.find((t) => t.name === name)?.description ?? ''
    const expected: Record<string, string> = {
      queue_merge: 'gh pr merge and gh run rerun',
      integrate: 'Instead of open_pr and queue_merge (gh pr create, gh pr merge)',
      merge_queue: 'Instead of gh pr list / gh run list',
      rebase_stack: 'Instead of git rebase --onto',
      ci_status: 'Instead of gh pr checks',
      read_failed_job: 'Instead of gh run view --log-failed',
      open_pr: 'Instead of gh pr create',
      comment: 'Instead of gh pr comment / gh issue comment',
      file_issue: 'Instead of gh issue create',
      release: 'Instead of gh release create',
    }
    for (const [name, words] of Object.entries(expected)) expect(description(name), name).toContain(words)
    const first = await call('help')
    expect(first.isError).toBe(false)
    expect((await call('help')).text).toBe(first.text)
    const named = new Set([...first.text.matchAll(/\b([a-z]+(?:_[a-z]+)+|help|comment|release)\b/g)].map((m) => m[1]!))
    const names = new Set(tools.map((t) => t.name))
    expect([...named].filter((n) => !names.has(n))).toEqual([])
    for (const n of ['queue_merge', 'rebase_stack', 'ci_status', 'read_failed_job', 'open_pr', 'comment', 'file_issue', 'release']) expect(named.has(n), n).toBe(true)
    expect(first.text).toContain('hand it over with integrate')
  })
})

describe('the watch command: the queuing session hears about its items', { timeout: 60_000 * SLOW }, () => {
  it('drives the queue while the app is stopped, and exits 3 with the attention message for its owner only', async () => {
    runtime(ghState({ prs: { '77': ghPr(77, { mergeStateStatus: 'DIRTY' }), '78': ghPr(78, { mergeStateStatus: 'DIRTY' }) } }), IDLE_SERVER)
    const mine = await call('queue_merge', { pr: 77, owner: 'tester' })
    await call('queue_merge', { pr: 78, owner: 'someone else' })
    await rt!.dispose({ awaitTree: true })
    forgetApp()
    const dir = queueFile().replace(/[\\/]merge-queue\.json$/, '')
    expect(mine.data.watch).toContain(dir.includes(' ') ? `"${dir}"` : dir)
    const r = await watch(['watch', '--data', dir, '--owner', 'tester', '--after', String(mine.data.seq)])
    expect(r.code).toBe(3)
    const lines = r.out.trim().split('\n')
    expect(lines[0]).toMatch(/^Merge queue: #77 \(feat\(apps\): change 77\) needs attention: conflict\./)
    expect(r.out).not.toContain('#78')
    expect(lines[1]).toMatch(/^Ack it with the board app's ack tool once handled: ack\(\{ owner: "tester", seqs: \[\d+\] \}\)/)
    expect(lines[2]).toBe('1 still queued for tester. To hear about them, run again in the background:')
    expect(lines[3]).toMatch(/merge-queue\.mjs"? watch --data "?.+"? --owner tester --after \d+$/)
    expect(filesNamed(dir, 'merge-queue.lease.json')).toEqual([])
  })

  it('exits 0 with the merge, and 6 when nothing happens before its deadline', async () => {
    runtime(ghState(), IDLE_SERVER)
    const q = await call('queue_merge', { pr: 77, owner: 'tester' })
    await rt!.dispose({ awaitTree: true })
    forgetApp()
    const dir = queueFile().replace(/[\\/]merge-queue\.json$/, '')
    const r = await watch(['watch', '--data', dir, '--owner', 'tester', '--after', String(q.data.seq)])
    expect(r.code).toBe(0)
    expect(r.out).toContain('Merge queue: merged #77')
    expect(r.out).toContain('Nothing left queued.')
    expect(writes().filter((w) => w[0] === 'merge')).toHaveLength(1)
    expect(writes().filter((w) => w[0] === 'merge')[0]![2]).toEqual(expect.arrayContaining(['--match-head-commit', SHA]))

    patchGh((s) => (s.prs['78'] = ghPr(78)))
    patchGh((s) => (s.checks[SHA] = [ghCheck('verify', null, 11)]))
    runtime(undefined, IDLE_SERVER)
    const p = await call('queue_merge', { pr: 78, owner: 'tester' })
    await rt!.dispose({ awaitTree: true })
    forgetApp()
    const quiet = await watch(['watch', '--data', dir, '--owner', 'tester', '--after', String(p.data.seq), '--minutes', '0.01'])
    expect(quiet.code).toBe(6)
    expect(quiet.out).toContain('No news in 0.01 minutes.')
    expect((await watch(['watch'])).code).toBe(2)
  })
})

function mainRepo(commits: { subject: string; files: string[] }[], { reach = false }: { reach?: boolean | 'noisy' } = {}) {
  const { origin, work } = githubStandIn(root)
  writeFileSync(join(work, 'README.md'), 'base\n')
  if (reach) {
    mkdirSync(join(work, '.github', 'scripts'), { recursive: true })
    const script = readFileSync(join(REPO_ROOT, '.github', 'scripts', 'ci-changes.mjs'), 'utf8')
    writeFileSync(join(work, '.github', 'scripts', 'ci-changes.mjs'), reach === 'noisy' ? `console.log('reading the files')\n${script}` : script)
  }
  g(work, 'add', '-A')
  g(work, 'commit', '-q', '-m', 'green base')
  const green = g(work, 'rev-parse', 'HEAD')
  const shas: string[] = []
  for (const c of commits) {
    for (const f of c.files) {
      mkdirSync(join(work, f, '..'), { recursive: true })
      writeFileSync(join(work, f), `${c.subject}\n`)
    }
    g(work, 'add', '-A')
    g(work, 'commit', '-q', '-m', c.subject)
    shas.push(g(work, 'rev-parse', 'HEAD'))
  }
  g(work, 'push', '-q', 'origin', 'main')
  return { work, origin, green, shas }
}

const mainRun = (id: number, sha: string, conclusion: string | null) => ({ ...ghRun(conclusion, 1, sha, { id, head_branch: 'main', event: 'push' }), created_at: '2026-10-17T08:00:00Z' })
const probeRun = (id: number, sha: string, conclusion: string) => ({ ...ghRun(conclusion, 1, sha, { id, head_branch: `queue/bisect-${sha.slice(0, 12)}`, event: 'workflow_dispatch' }), created_at: '2099-01-01T00:00:00Z' })
const failedJob = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'pnpm test', conclusion: 'failure' }] })


function guardRuntime(repo: ReturnType<typeof mainRepo>, state?: Gh, env: Record<string, string> = {}) {
  mkdirSync(appTmp(), { recursive: true })
  const tmp = { TMPDIR: appTmp(), TEMP: appTmp(), TMP: appTmp() }
  return runtime(
    state && ghState(state),
    {
      ...FAST_LAND,
      PROJECT_BOARD_QUEUE_GUARD: 'on',
      PROJECT_BOARD_QUEUE_GUARD_MS: '50',
      PROJECT_BOARD_QUEUE_CHECKOUT: repo.work,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(root, 'no-gitconfig'),
      ...tmp,
      ...env,
    },
    gitWrapper(fake.bin),
  )
}
const guardOnDisk = () => (filesNamed(join(root, 'data'), 'merge-queue.json').length ? (queueOnDisk().guard ?? {}) : {})
const issues = (): { title: string; body: string }[] => gh().issues ?? []
const mainRedNotices = () => notices().filter((e) => e.kind === 'main-red') as unknown as { kind: string; text: string; owner: string | null; to?: string }[]

describe('the main guard finds what broke main after it landed (#1259)', { timeout: 120_000 * SLOW }, () => {
  it("reads every main run: the newest red over an older green, the newest green over an older red, and counts the unfinished", () => {
    const r = (id: number, sha: string, status: string, conclusion: string | null) => ({ id, headSha: sha, status, conclusion })
    expect(mainVerdict([r(4, 'd', 'in_progress', null), r(3, 'c', 'completed', 'failure'), r(2, 'b', 'completed', 'failure'), r(1, 'a', 'completed', 'success')])).toMatchObject({ green: 'a', red: { id: 3 }, unfinished: 1 })
    expect(mainVerdict([r(3, 'c', 'completed', 'success'), r(2, 'b', 'completed', 'failure'), r(1, 'a', 'queued', null)])).toMatchObject({ green: 'c', red: null, unfinished: 1 })
  })

  it('suspects only a commit whose files reach the failed jobs, and blames a suspect only between a green and a red probe', () => {
    const c = (sha: string, files: string[]) => ({ sha, files })
    const answer = { groups: { 'keeper e2e': 'host' }, reach: { a: false, b: true } }
    expect(reachable([c('a', ['docs/x.md']), c('b', ['apps/desktop/k.rs'])], answer).map((x: { sha: string }) => x.sha)).toEqual(['b'])
    expect(reachable([c('a', []), c('b', [])], null).map((x: { sha: string }) => x.sha)).toEqual(['a', 'b'])
    const commits = ['a', 'b', 'c', 'd'].map((sha) => c(sha, []))
    const confirm = { index: 2, how: 'by paths' }
    expect(nextStep({ commits, good: -1, bad: 3, confirm })).toMatchObject({ index: 1 })
    expect(nextStep({ commits, good: 1, bad: 3, confirm })).toMatchObject({ index: 2 })
    expect(nextStep({ commits, good: 1, bad: 2, confirm })).toMatchObject({ culprit: commits[2], how: expect.stringContaining('confirmed') })
    expect(nextStep({ commits, good: -1, bad: 1, confirm })).toEqual({ refuted: true })
    expect(nextStep({ commits, good: 2, bad: 3, confirm })).toEqual({ refuted: true })
  })

  it('reads nothing of main while the queue has landed nothing', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    guardRuntime(repo, { branchRuns: { main: [mainRun(990, repo.shas[0]!, 'failure'), mainRun(980, repo.green, 'success')] } })
    await call('merge_queue')
    await polls(6)
    expect(ghCalls().some((a) => a.join(' ').includes('event=push'))).toBe(false)
    expect(issues()).toEqual([])
  })

  it('the only commit since the last green one is the culprit: an issue with the failure, and its session is told once', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', state: 'merged', commit: repo.shas[0], title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, repo.shas[0]!, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      logs: { '31': 'FAIL unit packages/ui/src/a.test.ts > renders\nAssertionError: expected 1 to be 2' },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the issue and the notice')
    expect(issues()[0]!.title).toBe('Main is red since #81 feat(ui): change 81')
    expect(issues()[0]!.body).toContain('the only commit since the last green one')
    expect(issues()[0]!.body).toContain('FAIL unit packages/ui/src/a.test.ts > renders')
    expect(mainRedNotices()).toHaveLength(1)
    expect(mainRedNotices()[0]!.owner).toBe('tester')
    expect(mainRedNotices()[0]!.text).toContain('Merge queue: main went red after #81 (feat(ui): change 81 (#81)) landed: verify failed at')
    await polls(11)
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices()).toHaveLength(1)
    expect(guardOnDisk().hunt).toMatchObject({ red: repo.shas[0], outcome: 'reported', culprit: { sha: repo.shas[0] } })
    expect((gh().dispatched ?? []).filter((d: { ref: string }) => d.ref.startsWith('queue/bisect-'))).toEqual([])
  })

  it("blames no commit whose files the failed job never runs for: the issue says so", async () => {
    const files = [
      'docs/design-system.md',
      'e2e/inbox-pane.spec.ts',
      'packages/ui/src/components/bubble.ts',
      'packages/ui/src/features/inbox/Inbox.tsx',
      'packages/ui/src/features/inbox/MailView.tsx',
      'packages/ui/src/features/session/LastAnswer.tsx',
      'packages/ui/src/features/session/MailMark.tsx',
      'packages/ui/src/features/session/chat-rows/ChatRow.tsx',
      'packages/ui/src/features/session/chat-rows/bubbleLook.ts',
      'packages/ui/src/features/session/chat-stream/ChatStream.tsx',
      'packages/ui/src/features/session/chat-stream/StickyUser.tsx',
      'packages/ui/src/features/session/useReadGiveUp.ts',
      'packages/ui/src/store/mail.ts',
      'packages/ui/src/store/store-mail.test.ts',
      'tooling/guard-exceptions.js',
    ]
    const repo = mainRepo([{ subject: 'fix(inbox): follow-ups (#85)', files }], { reach: 'noisy' })
    seedQueue([{ repo: R, pr: 85, lowers: [], owner: 'tester', state: 'merged', commit: repo.shas[0], title: 'fix(inbox): follow-ups', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, repo.shas[0]!, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'host tests, remote Node (windows-2022 2/3)')] },
      logs: { '31': 'FAIL unit packages/agent-host/src/adapters/antigravity/replay.test.ts > a replay the adapter departs from\nError: ENOTEMPTY' },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the issue and the notice')
    expect(issues()[0]!.title).toBe(`Main is red at ${repo.shas[0]!.slice(0, 7)}, not attributable to ${repo.shas[0]!.slice(0, 7)}`)
    expect(issues()[0]!.body).toContain('changed a file that .github/scripts/ci-changes.mjs counts for host tests, remote Node (windows-2022 2/3), so none is blamed. It failed again when rerun')
    expect(issues()[0]!.body).toContain('Nothing was changed on main, and no commit is named.')
    expect(guardOnDisk().hunt).toMatchObject({ red: repo.shas[0], outcome: 'reported', unreached: { shas: [repo.shas[0]] } })
  })

  it('still blames a commit whose files the failed job runs for', async () => {
    const repo = mainRepo([{ subject: 'fix(host): a change 86 (#86)', files: ['packages/agent-host/src/sessions/x.ts'] }], { reach: true })
    seedQueue([{ repo: R, pr: 86, lowers: [], owner: 'tester', state: 'merged', commit: repo.shas[0], title: 'fix(host): a change 86', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, repo.shas[0]!, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'host tests, remote Node (windows-2022 2/3)')] },
      logs: { '31': 'FAIL unit packages/agent-host/src/sessions/x.test.ts > starts\nAssertionError: expected 1 to be 2' },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the issue and the notice')
    expect(issues()[0]!.title).toBe('Main is red since #86 fix(host): a change 86')
    expect(guardOnDisk().hunt).toMatchObject({ red: repo.shas[0], outcome: 'reported', culprit: { sha: repo.shas[0], how: 'the only commit since the last green one' } })
  })

  const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
  const answers = (list: [string, string, number][]) =>
    Object.fromEntries(list.map(([sha, conclusion, id]) => [`dispatch:${probe(sha)}`, { branchRuns: { [probe(sha)]: [probeRun(id, sha, conclusion)] } }]))
  const keeperRepo = () =>
    mainRepo([
      { subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] },
      { subject: 'fix(desktop): change 82 (#82)', files: ['apps/desktop/src-tauri/src/keeper.rs'] },
      { subject: 'docs: change 83 (#83)', files: ['docs/a.md'] },
    ], { reach: true })

  it("suspects the one commit whose files reach the failed job, and blames it only once the full tier passed before it and failed on it", async () => {
    const repo = keeperRepo()
    const [c1, c2] = repo.shas as [string, string, string]
    landed(repo.shas[2]!)
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, repo.shas[2]!, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'keeper e2e (linux)')] },
      on: answers([
        [c1, 'success', 991],
        [c2, 'failure', 992],
      ]),
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the culprit')
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c2, how: expect.stringMatching(/whose files reach keeper e2e \(linux\), confirmed: the full tier passed on the commit before it and failed on it/) })
    expect(gh().dispatched.map((d: { ref: string }) => d.ref)).toEqual([probe(c1), probe(c2)])
    expect(issues()[0]!.title).toBe('Main is red since #82 fix(desktop): change 82')
  })

  it('bisects when the suspect by what it reaches is refuted: the commit before it failed too', async () => {
    const repo = keeperRepo()
    const [c1] = repo.shas as [string, string, string]
    landed(repo.shas[2]!)
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, repo.shas[2]!, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'keeper e2e (linux)')] },
      on: answers([[c1, 'failure', 991]]),
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the culprit')
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c1, how: expect.stringContaining('bisected') })
    expect(guardOnDisk().hunt.refuted).toContain('whose files reach keeper e2e (linux)')
    expect(issues()[0]!.title).toBe('Main is red since #81 feat(ui): change 81')
  })

  it("gives up on a bisect whose probe's run does not finish, and says so in the issue", async () => {
    const repo = mainRepo(['81', '82', '83'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    landed(repo.shas[2]!)
    guardRuntime(
      repo,
      { branchRuns: { main: [mainRun(990, repo.shas[2]!, 'failure'), mainRun(980, repo.green, 'success')] }, jobs: { 990: [failedJob(31, 'verify')] } },
      { PROJECT_BOARD_QUEUE_PROBE_MS: '300' },
    )
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'giving up')
    expect(guardOnDisk().hunt.culprit ?? null).toBe(null)
    expect(issues()[0]!.body).toContain("(a bisect step) had not finished after")
    expect(writes().map(short2)).toContain(`delete ${probe(repo.shas[0]!)}`)
  })

  it("holds landing while more of main's full runs than allowed are unfinished, and lands once they finish", async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    landed(repo.shas[0]!)
    const going = (id: number) => ({ ...mainRun(id, repo.shas[0]!, null), status: 'in_progress' })
    guardRuntime(repo, { branchRuns: { main: [going(994), going(993), going(992), mainRun(980, repo.green, 'success')] } }, { PROJECT_BOARD_QUEUE_MAX_MAIN_RUNS: '2', ...NO_TIERS })
    await call('merge_queue')
    await until(() => guardOnDisk().unfinished === 3, 'the count')
    await call('queue_merge', { pr: 77, owner: 'tester' })
    const held = await call('merge_queue')
    expect(held.text).toContain("Landing held: 3 of main's full runs unfinished (at most 2, #1259).")
    await polls(11)
    expect(writes().map(short2)).not.toContain('merge 77')
    patchGh((s) => (s.branchRuns.main = [going(994), mainRun(993, repo.shas[0]!, 'success'), mainRun(992, repo.shas[0]!, 'success'), mainRun(980, repo.green, 'success')]))
    await until((x) => stateOf(x) === 'merged', 'the landing')
  })

  it('bisects otherwise: the full tier on the middle commit, then on the next, and the culprit is the first that fails', async () => {
    const repo = mainRepo(['81', '82', '83', '84'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [, c2, c3, c4] = repo.shas as [string, string, string, string]
    const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
    landed(c4)
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c4, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      on: {
        [`dispatch:${probe(c2)}`]: { branchRuns: { [probe(c2)]: [probeRun(991, c2, 'success')] } },
        [`dispatch:${probe(c3)}`]: { branchRuns: { [probe(c3)]: [probeRun(992, c3, 'failure')] } },
      },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the bisect')
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c3, how: expect.stringContaining('bisected') })
    expect(gh().dispatched).toEqual([
      { ref: probe(c2), inputs: { tier: 'full' } },
      { ref: probe(c3), inputs: { tier: 'full' } },
    ])
    expect(writes().map(short2)).toEqual(expect.arrayContaining([`branch ${probe(c2)}`, `delete ${probe(c2)}`, `branch ${probe(c3)}`, `delete ${probe(c3)}`]))
    expect(issues()[0]!.title).toBe('Main is red since #83 feat(apps): change 83')
  })

  it('starts a probe once its branch shows the commit, and once more when the run that came is on another commit (#2201)', async () => {
    const repo = mainRepo(['81', '82', '83', '84'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [, c2, c3, c4] = repo.shas as [string, string, string, string]
    const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
    landed(c4)
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c4, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      headStale: { n: 2 },
      dispatchStale: 1,
      on: {
        [`dispatch:${probe(c2)}`]: { branchRuns: { [probe(c2)]: [probeRun(991, c2, 'success')] } },
        [`dispatch:${probe(c3)}`]: { branchRuns: { [probe(c3)]: [probeRun(992, c3, 'failure')] } },
      },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the bisect')
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c3 })
    expect(gh().dispatched.map((d: { ref: string }) => d.ref)).toEqual([probe(c2), probe(c2), probe(c3)])
    expect(gh().headReads).toBeGreaterThanOrEqual(3)
    expect(writes().filter((w) => w[0] === 'cancel' && w[1] === '960')).toHaveLength(1)
  })

  it('starts a probe again for a run that came cancelled even after a stray run used up its restart (#2201)', async () => {
    const repo = mainRepo(['81', '82', '83', '84'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [, c2, , c4] = repo.shas as [string, string, string, string]
    const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
    landed(c4)
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c4, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      dispatchStale: 1,
      on: { [`dispatch:${probe(c2)}`]: { branchRuns: { [probe(c2)]: [probeRun(991, c2, 'cancelled')] } } },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the bisect to give up')
    expect(gh().dispatched.map((d: { ref: string }) => d.ref)).toEqual([probe(c2), probe(c2), probe(c2)])
  })

  it('does nothing while main is green, and keeps the app running while main has a run going', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const going = { ...mainRun(990, repo.shas[0]!, null), status: 'in_progress' }
    landed(repo.shas[0]!)
    const r = guardRuntime(repo, { branchRuns: { main: [going, mainRun(980, repo.green, 'success')] } })
    const busy = () => r.list().find((a) => a.appId === 'project-board')?.busy
    await call('merge_queue')
    await until(() => guardOnDisk().green === repo.green && busy() === "main guard, waiting for main's full run", 'the hold')
    patchGh((s) => (s.branchRuns.main = [mainRun(990, repo.shas[0]!, 'success'), mainRun(980, repo.green, 'success')]))
    await until(() => guardOnDisk().green === repo.shas[0] && busy() === undefined, 'green and the release')
    expect(issues()).toEqual([])
  })
})

const redOn = (repo: ReturnType<typeof mainRepo>, sha: string) => ({
  branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
  jobs: { 990: [failedJob(31, 'verify')] },
})
const landedBy = (owner: string, pr: number, commit: string) => ({ repo: R, pr, lowers: [], owner, author: 'writer', notice: `address of ${owner}`, state: 'merged', commit, title: `feat(ui): change ${pr}`, updatedAt: new Date().toISOString(), reruns: {} })
const branchesOf = (repo: ReturnType<typeof mainRepo>) => g(repo.origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')

describe('the main guard only reports what broke main (#3320)', { timeout: 120_000 * SLOW }, () => {
  const twoCommits = () =>
    mainRepo([
      { subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] },
      { subject: 'feat(ui): change 82 (#82)', files: ['packages/ui/src/b.ts'] },
    ])
  const nothingMade = (repo: ReturnType<typeof mainRepo>, items: number) => {
    expect(writes().filter((w) => ['pr-create', 'branch', 'close', 'merge'].includes(w[0]))).toEqual([])
    expect(branchesOf(repo)).toEqual(['main'])
    expect(queueOnDisk().items).toHaveLength(items)
    expect(queueOnDisk().items.every((i: { state: string }) => i.state === 'merged')).toBe(true)
  }

  it('names the likely commit, how it was found, the doubt and the choice, in one issue and one message, and makes nothing', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([landedBy('tester', 81, sha)])
    guardRuntime(repo, { ...redOn(repo, sha), logs: { '31': 'FAIL unit packages/ui/src/a.test.ts > renders' } })
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    await polls(6)
    nothingMade(repo, 1)
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices()).toHaveLength(1)
    const { owner, text } = mainRedNotices()[0]!
    expect(owner).toBe('tester')
    expect(text).toContain('FAIL unit packages/ui/src/a.test.ts > renders')
    expect(text).toContain('#81 is the likely cause: the only commit since the last green one.')
    for (const said of [text, issues()[0]!.body]) {
      expect(said).toContain('one green run on the commit before it proves little')
      expect(said).toContain('Nothing was changed on main: decide between a repair and a revert.')
    }
    expect(guardOnDisk().hunt).toMatchObject({ outcome: 'reported', issue: 501, culprit: { sha } })
  })

  it('makes nothing when no commit is found, and tells the session that landed the newest commit of the red run', async () => {
    const repo = twoCommits()
    seedQueue([landedBy('first', 81, repo.shas[0]!), landedBy('newest', 82, repo.shas[1]!)])
    guardRuntime(repo, { ...redOn(repo, repo.shas[1]!), branchRuns: { main: [mainRun(990, repo.shas[1]!, 'failure')] } })
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    await polls(6)
    nothingMade(repo, 2)
    expect(issues().map((i) => i.title)).toEqual([`Main is red at ${repo.shas[1]!.slice(0, 7)}; the commit that caused it was not found`])
    expect(mainRedNotices()).toHaveLength(1)
    expect(mainRedNotices()[0]).toMatchObject({ owner: 'newest', to: 'address of newest' })
    expect(mainRedNotices()[0]!.text).toContain('the commit that caused it was not found: no fully green commit of main is known')
  })

  it("makes nothing for the runner's own failure, and tells the session that landed the newest commit of the red run", async () => {
    const repo = twoCommits()
    seedQueue([landedBy('first', 81, repo.shas[0]!), landedBy('newest', 82, repo.shas[1]!)])
    const install = { id: 31, name: 'e2e (webkit 4/5)', status: 'completed', conclusion: 'failure', steps: [{ name: 'Install WebKit', conclusion: 'failure' }] }
    guardRuntime(repo, { ...redOn(repo, repo.shas[1]!), jobs: { 990: [install] }, rerunError: 'Unable to retry this workflow run (HTTP 403)' })
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    await polls(6)
    nothingMade(repo, 2)
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices()).toHaveLength(1)
    expect(mainRedNotices()[0]).toMatchObject({ owner: 'newest', to: 'address of newest' })
    expect(mainRedNotices()[0]!.text).toContain("an infrastructure failure, not a commit's")
  })

  it('tells the session of the newest commit when the likely one was landed by hand, and leaves only the issue when both were', async () => {
    const repo = twoCommits()
    const [first, last] = repo.shas as [string, string]
    const told = async (items: Record<string, unknown>[]) => {
      const red = { red: last, jobs: ['verify'], kind: 'test' }
      seedQueue(items, { acting: { red: last, found: { red, culprit: { sha: first, subject: 'feat(ui): change 81 (#81)' }, how: 'x' } } })
      guardRuntime(repo, { branchRuns: { main: [mainRun(991, last, 'success')] } })
      await until(() => mainRedNotices().length > 0, 'the message')
      await rt!.dispose({ awaitTree: true })
      forgetApp()
      expect(issues()).toHaveLength(1)
      expect(mainRedNotices()).toHaveLength(1)
      return mainRedNotices()[0]
    }
    const newest = landedBy('newest', 82, last)
    expect(await told([newest])).toMatchObject({ owner: 'newest', to: 'address of newest' })
    expect(await told([landedBy('first', 81, first), newest])).toMatchObject({ owner: 'first', to: 'address of first' })
    const nobody = await told([landedBy('other', 80, repo.green)])
    expect(nobody).toMatchObject({ owner: null, pr: 81 })
    expect(nobody).not.toHaveProperty('to')
  })

  it.each(['green', 'still red', 'red for another commit'])('ends in one issue, one message and no note wherever a report stopped, with main %s afterwards', async (then) => {
    const repo = twoCommits()
    const [a, b] = repo.shas as [string, string]
    const { branchRuns, jobs } = redOn(repo, a)
    for (const { stop, issuesDown, made } of [
      { stop: 'before the issue is filed', issuesDown: 'before', made: [0, 0] },
      { stop: 'after the issue is filed, before the message', issuesDown: 'after', made: [1, 0] },
      { stop: 'after the message', issuesDown: null, made: [1, 1] },
    ]) {
      seedQueue([landedBy('first', 81, a), landedBy('newest', 82, b)])
      guardRuntime(repo, { origin: repo.origin, branchRuns, jobs: { ...jobs, 991: [failedJob(32, 'verify')] }, probeAnswers: { [`queue/bisect-${b.slice(0, 12)}`]: 'failure' }, issuesDown })
      await until(() => !!(issuesDown ? guardOnDisk().lastError : guardOnDisk().hunt?.endedAt), `the stop ${stop}`)
      await rt!.dispose({ awaitTree: true })
      forgetApp()
      expect([issues().length, mainRedNotices().length], stop).toEqual(made)
      patchGh((s) => {
        s.issuesDown = null
        if (then !== 'still red') s.branchRuns.main.unshift(mainRun(991, b, then === 'green' ? 'success' : 'failure'))
      })
      guardRuntime(repo)
      if (then === 'green') await until(() => guardOnDisk().green === b, `main green, stopped ${stop}`)
      if (then === 'red for another commit') await until(() => guardOnDisk().hunt?.red === b && guardOnDisk().hunt?.endedAt, `the next red, stopped ${stop}`)
      await polls(6)
      await rt!.dispose({ awaitTree: true })
      forgetApp()
      const reds = then === 'red for another commit' ? 2 : 1
      expect(issues().map((i) => /since (#\d+)/.exec(i.title)?.[1]), stop).toEqual(['#81', '#82'].slice(0, reds))
      expect(mainRedNotices().map((n) => [n.owner, /went red after \S*(#\d+)/.exec(n.text)?.[1], /(#50\d) has the failure/.exec(n.text)?.[1]]), stop).toEqual(
        [['first', '#81', '#501'], ['newest', '#82', '#502']].slice(0, reds),
      )
      expect(guardOnDisk().acting, stop).toBeUndefined()
      expect(guardOnDisk().hunted, stop).toEqual([a, b].slice(0, reds))
    }
  })

  it("counts main's unfinished runs while GitHub refuses the issue, so a report that waits holds no landing", async () => {
    const repo = twoCommits()
    const [a, b] = repo.shas as [string, string]
    seedQueue([landedBy('first', 81, a), landedBy('newest', 82, b)])
    const going = { ...mainRun(991, b, null), status: 'in_progress' }
    const { branchRuns, jobs } = redOn(repo, a)
    guardRuntime(repo, { branchRuns: { main: [going, ...branchRuns.main] }, jobs, issuesDown: 'before' })
    await until(() => !!guardOnDisk().acting && guardOnDisk().unfinished === 1, 'the report that waits')
    patchGh((s) => (s.branchRuns.main[0] = mainRun(991, b, 'success')))
    await until(() => guardOnDisk().unfinished === 0, 'the count')
    expect(guardOnDisk().acting).toMatchObject({ red: a })
    expect(mainRedNotices()).toEqual([])
  })

  it('says nothing again when another driver finished the report and began the next while GitHub was filing the issue', async () => {
    const repo = twoCommits()
    const [a, b] = repo.shas as [string, string]
    seedQueue([landedBy('first', 81, a), landedBy('newest', 82, b)])
    guardRuntime(repo, { ...redOn(repo, a), finishedElsewhere: queueFile() })
    await until(() => issues().length > 0, 'the issue')
    await polls(6)
    expect(mainRedNotices()).toEqual([])
    expect(guardOnDisk()).toMatchObject({ hunted: [a], acting: { red: 'f'.repeat(40) } })
    expect(issues()).toHaveLength(1)
  })

  it('names a chore(release) commit that changes brand.ts like any other', async () => {
    const subject = 'chore(release): 1.2.3 (#81)'
    const repo = mainRepo([{ subject, files: ['packages/protocol/src/brand.ts'] }])
    seedQueue([landedBy('tester', 81, repo.shas[0]!)])
    guardRuntime(repo, redOn(repo, repo.shas[0]!))
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: repo.shas[0] })
    expect(issues()[0]!.title).toBe('Main is red since #81 chore(release): 1.2.3')
  })

  it('reads a queue an older board left with a revert of its own waiting: it is a pull request like any other, and nothing is taken back', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    const at = new Date().toISOString()
    const revert = { pr: 78, branch: `revert/${sha.slice(0, 12)}`, sha: 'f'.repeat(40) }
    const ended = { red: sha, run: 990, attempt: 2, kind: 'test', issue: 5, outcome: 'reverting', revert, endedAt: at, culprit: { sha, subject: 'feat(ui): change 81 (#81)', how: 'the only commit since the last green one' } }
    seedQueue([landedBy('tester', 81, sha), { repo: R, pr: 78, lowers: [], owner: 'tester', author: 'writer', state: 'waiting', front: at, guardRevert: true, queuedAt: at, updatedAt: at, nextAt: at, title: 'revert: feat(ui): change 81', reruns: {} }], {
      green: repo.green,
      hunt: ended,
      hunted: [sha],
      known: [{ sha, subject: 'feat(ui): change 81 (#81)', pr: 78 }],
      blamed: [{ ...ended, run: 970, issue: 4, revert: { ...revert, pr: 79 } }],
    })
    guardRuntime(repo, { branchRuns: { main: [{ ...mainRun(990, sha, 'success'), run_attempt: 3 }, mainRun(980, repo.green, 'success')] }, prs: { '77': ghPr(77), '78': ghPr(78) } })
    await call('merge_queue')
    await until(() => guardOnDisk().green === sha && queueOnDisk().items.find((i: { pr: number }) => i.pr === 78)?.head, 'main green and the revert polled')
    await polls(6)
    expect(guardOnDisk().hunt).toBe(null)
    expect(guardOnDisk().lastError).toBeUndefined()
    expect(writes().filter((w) => ['close', 'issue', 'pr-create', 'comment', 'labels'].includes(w[0]))).toEqual([])
    expect(queueOnDisk().items.find((i: { pr: number }) => i.pr === 78)).toMatchObject({ front: at })
  })

  it('ends a hunt an older board began in a report', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    const commits = [{ sha, subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'], pos: 0 }]
    seedQueue([landedBy('tester', 81, sha)], { green: repo.green, hunt: { red: sha, run: 990, jobs: ['verify'], line: '', attempt: 2, kind: 'test', green: repo.green, all: commits, commits, good: -1, bad: 0, probe: null } })
    guardRuntime(repo, redOn(repo, sha))
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    nothingMade(repo, 1)
    expect(guardOnDisk().hunt).toMatchObject({ outcome: 'reported', issue: 501, culprit: { sha } })
  })
})

function landedPr(commit: string, pr = 90) {
  seedQueue([{ repo: R, pr, lowers: [], owner: 'other', state: 'merged', commit, title: `change ${pr}`, updatedAt: new Date().toISOString(), reruns: {} }])
}

const WEBKIT_INSTALL_LOG = readFileSync(join(REPO_ROOT, 'tooling/fixtures/ci-log-webkit-install-403.txt'), 'utf8')
const CRATES_DNS_LOG = readFileSync(join(REPO_ROOT, 'tooling/fixtures/ci-log-crates-dns.txt'), 'utf8')
const UPLOAD_ENOTFOUND_LOG = readFileSync(join(REPO_ROOT, 'tooling/fixtures/ci-log-artifact-upload-enotfound.txt'), 'utf8')

describe("the main guard blames no commit for the runner's own failure (#1435)", { timeout: 120_000 * SLOW }, () => {
  const webkitJob = (id: number) => ({
    id,
    name: 'e2e (webkit 4/5)',
    status: 'completed',
    conclusion: 'failure',
    steps: [
      { name: 'Set up job', conclusion: 'success' },
      { name: 'Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', conclusion: 'success' },
      { name: 'Run pnpm install --frozen-lockfile', conclusion: 'success' },
      { name: 'Install WebKit', conclusion: 'failure' },
      { name: 'pnpm e2e (shard 4/5)', conclusion: 'skipped' },
      { name: 'Run actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9', conclusion: 'failure' },
    ],
  })
  const secondAttempt = (sha: string, conclusion: string) => ({ ...mainRun(990, sha, conclusion), run_attempt: 2 })
  const quoted = 'E: Failed to fetch https://packages.microsoft.com/ubuntu/24.04/prod/dists/noble/InRelease 403 Forbidden [IP: 13.107.246.40 443]'
  const redInSetup = (repo: ReturnType<typeof mainRepo>, sha: string, rerun: Gh) => ({
    branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
    jobs: { 990: [webkitJob(31)] },
    logs: { '31': WEBKIT_INSTALL_LOG },
    on: { 'rerun-failed:990': rerun },
  })
  const reruns = () => writes().filter((w) => w[0] === 'rerun-failed')

  it('reports a job whose only failed step is the upload that keeps the test times, failing again after the rerun', async () => {
    const repo = mainRepo([{ subject: 'chore(deps): bump a package (#81)', files: ['pnpm-lock.yaml'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    const ok = (name: string) => ({ name, conclusion: 'success' })
    const macosJob = {
      id: 33,
      name: 'macos tests',
      status: 'completed',
      conclusion: 'failure',
      steps: [
        ok('Set up job'),
        ok('Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'),
        ok('Run ./.github/actions/setup'),
        ok('Run pnpm install --frozen-lockfile'),
        ok('Say which Node runs the tests'),
        { name: 'pnpm test (the tests that touch the OS)', conclusion: 'skipped' },
        ok('pnpm test (host, protocol, launcher)'),
        ok('Say which test files took longest'),
        { name: 'Upload the test times', conclusion: 'failure' },
        ok('Post Run ./.github/actions/setup'),
        ok('Post Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'),
        ok('Complete job'),
      ],
    }
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [macosJob] },
      logs: { '33': UPLOAD_ENOTFOUND_LOG },
      on: { 'rerun-failed:990': { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    await polls(11)
    expect(reruns()).toHaveLength(1)
    expect(queueOnDisk().items.filter((i: any) => i.state !== 'merged')).toEqual([])
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure, not a commit's`)
    expect(issues()[0]!.body).toContain('The step that failed first: "Upload the test times"')
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'infrastructure', outcome: 'reported' })
  })

  it('reports an infrastructure failure that fails the same way again, once, quoting the step that failed first', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, redInSetup(repo, sha, { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } }))
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    await polls(11)
    expect(reruns()).toHaveLength(1)
    expect(queueOnDisk().items.filter((i: any) => i.state !== 'merged')).toEqual([])
    expect(issues()).toHaveLength(1)
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure, not a commit's`)
    expect(issues()[0]!.body).toContain('Kind of failure: **infrastructure failure**')
    expect(issues()[0]!.body).toContain('The step that failed first: "Install WebKit"')
    expect(issues()[0]!.body).toContain(quoted)
    expect(issues()[0]!.body).not.toContain('No files were found')
    expect(issues()[0]!.body).toContain('failed the same way again after one rerun. None of the 1 commit since the last green one changed what the setup installs')
    expect(mainRedNotices()).toHaveLength(1)
    expect(mainRedNotices()[0]!.text).toContain('an infrastructure failure, not a commit')
    expect(mainRedNotices()[0]!.text).toContain('e2e (webkit 4/5) failed at')
    expect(mainRedNotices()[0]!.text).toContain('(infrastructure failure)')
    expect(mainRedNotices()[0]!.text).not.toContain('No files were found')
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'infrastructure', step: 'Install WebKit', outcome: 'reported' })
  })

  it('reports crates that could not be fetched, failing the same way again, as infrastructure', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    const ok = (name: string) => ({ name, conclusion: 'success' })
    const steps = [ok('Set up job'), ok('Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'), ok('Run dtolnay/rust-toolchain@6bed0761d98439e5a578e2877258200ad565ba87'), { name: 'Fetch the crates', conclusion: 'failure' }, { name: 'cargo test', conclusion: 'skipped' }]
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [{ id: 34, name: 'content verify (macos-15)', status: 'completed', conclusion: 'failure', steps }] },
      logs: { '34': CRATES_DNS_LOG },
      on: { 'rerun-failed:990': { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    await polls(11)
    expect(reruns()).toHaveLength(1)
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure, not a commit's`)
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'infrastructure', step: 'Fetch the crates', outcome: 'reported' })
  })

  it('names the culprit, saying it is a test failure, when the rerun fails inside the test steps', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    const testFailure = { id: 32, name: 'e2e (webkit 4/5)', status: 'completed', conclusion: 'failure', steps: webkitJob(32).steps.map((s) => (s.name === 'Install WebKit' ? { ...s, conclusion: 'success' } : s.name === 'pnpm e2e (shard 4/5)' ? { ...s, conclusion: 'failure' } : s)) }
    guardRuntime(repo, {
      ...redInSetup(repo, sha, { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] }, jobs: { 990: [testFailure] }, logs: { '32': '##[group]Run pnpm e2e\nFAIL e2e/a.spec.ts > opens\nError: expected 1 to be 2\n##[error]Process completed with exit code 1.' } }),
    })
    await call('merge_queue')
    await until(() => guardOnDisk().hunt?.culprit && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toHaveLength(1)
    expect(issues()[0]!.title).toBe('Main is red since #81 feat(ui): change 81')
    expect(issues()[0]!.body).toContain('Kind of failure: **test failure**')
    expect(mainRedNotices()[0]!.text).toContain('e2e (webkit 4/5) failed at')
    expect(mainRedNotices()[0]!.text).toContain('(test failure)')
    expect(guardOnDisk().hunt).toMatchObject({ kind: 'test', outcome: 'reported' })
  })

  const outOfTime = (id: number, inStep: string) => ({
    ...webkitJob(id),
    conclusion: 'cancelled',
    steps: webkitJob(id).steps.map((s) => (s.name === inStep ? { ...s, conclusion: 'cancelled' } : s.name === 'Install WebKit' ? { ...s, conclusion: 'success' } : s.name.startsWith('Run actions/upload') ? { ...s, conclusion: 'skipped' } : s)),
  })
  const SHUTDOWN_FIXTURE = readFileSync(join(REPO_ROOT, 'tooling/fixtures/ci-log-runner-shutdown.txt'), 'utf8')
  const cutShort = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'pnpm e2e (shard 1/5)', conclusion: 'failure' }] })

  it('hunts the commit when the runner is shut down under the same job again after the rerun: it can be the commit that exhausts the runner', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [cutShort(31, 'e2e (chromium 1/5)')] },
      annotations: { '31': [{ message: 'The operation was canceled.' }] },
      logs: { '31': SHUTDOWN_FIXTURE },
      on: { 'rerun-failed:990': { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => guardOnDisk().hunt?.culprit && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'test', cause: 'runner', outcome: 'reported' })
    expect(JSON.stringify(guardOnDisk().hunt)).not.toContain('archive.spec.ts')
  })

  it('only reports a shutdown that hits another job on the rerun: it is not the same job failing again', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }, { subject: 'feat(ui): change 82 (#82)', files: ['packages/ui/src/b.ts'] }])
    const sha = repo.shas[1]!
    seedQueue([{ repo: R, pr: 82, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 82', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [cutShort(31, 'e2e (chromium 1/5)')] },
      annotations: { '31': [{ message: 'The operation was canceled.' }], '32': [{ message: 'The operation was canceled.' }] },
      logs: { '31': SHUTDOWN_FIXTURE, '32': SHUTDOWN_FIXTURE },
      on: { 'rerun-failed:990': { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] }, jobs: { 990: [cutShort(32, 'e2e (chromium 2/5)')] } } },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    await polls(11)
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(issues()).toHaveLength(1)
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure, not a commit's`)
    expect(issues()[0]!.body).toContain('a lost runner')
    expect(issues()[0]!.body).not.toContain('archive.spec.ts')
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'infrastructure', cause: 'runner', outcome: 'reported' })
  })

  const limitNote = { '31': [{ message: 'The job has exceeded the maximum execution time of 15 minutes.' }] }

  it('reruns a job that ran out of time in the browser install once, then reports it when no commit changed what the setup installs', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    const stalled = outOfTime(31, 'Install WebKit')
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [stalled] },
      annotations: limitNote,
      logs: { '31': '##[group]Run pnpm exec playwright install --with-deps webkit\nGet:97 http://azure.archive.ubuntu.com/ubuntu noble/universe amd64 freepats all 20060219-4build1 [5400 kB]' },
      on: { 'rerun-failed:990': { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    await polls(11)
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(queueOnDisk().items.filter((i: any) => i.state !== 'merged')).toEqual([])
    expect(issues()).toHaveLength(1)
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure, not a commit's`)
    expect(issues()[0]!.body).toContain('Kind of failure: **infrastructure failure**')
    expect(issues()[0]!.body).toContain('step "Install WebKit" in e2e (webkit 4/5): a job that hit its timeout')
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'infrastructure', cause: 'timeout', step: 'Install WebKit', outcome: 'reported' })
  })

  it('hunts the commit that changed what the setup installs when the install runs out of time again after a rerun (a change that makes it hang)', async () => {
    const repo = mainRepo([{ subject: 'ci: add a system library (#81)', files: ['.github/workflows/build.yml'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'ci: add a system library', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [outOfTime(31, 'Install WebKit')] },
      annotations: limitNote,
      logs: { '31': '##[group]Run pnpm exec playwright install --with-deps webkit\nGet:97 http://azure.archive.ubuntu.com/ubuntu noble/universe amd64 freepats all 20060219-4build1 [5400 kB]' },
      on: { 'rerun-failed:990': { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => guardOnDisk().hunt?.culprit && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toHaveLength(1)
    expect(guardOnDisk().hunt).toMatchObject({ kind: 'setup', touched: [sha.slice(0, 7)], step: 'Install WebKit', outcome: 'reported' })
  })

  it('still hunts a commit when the job ran out of time in the tests, after one rerun', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    const hung = outOfTime(31, 'pnpm e2e (shard 4/5)')
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [hung] },
      annotations: limitNote,
      logs: { '31': '##[group]Run pnpm e2e\n  ✓ e2e/a.spec.ts opens' },
      on: { 'rerun-failed:990': { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => guardOnDisk().hunt?.culprit && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toHaveLength(1)
    expect(guardOnDisk().hunt).toMatchObject({ kind: 'test', outcome: 'reported' })
  })

  const UNKNOWN_PACKAGE_LOG = [
    '2026-10-21T04:11:03.5000000Z ##[group]Run pnpm exec playwright install --with-deps webkit',
    '2026-10-21T04:11:03.5300000Z ##[endgroup]',
    '2026-10-21T04:11:07.9000000Z E: Unable to locate package libwebkit-nope',
    '2026-10-21T04:11:08.0000000Z Failed to install browsers',
    '2026-10-21T04:11:08.0200000Z ##[error]Process completed with exit code 1.',
    '2026-10-21T04:11:08.6000000Z ##[error]No files were found with the provided path: blob-report. No artifacts will be uploaded.',
  ].join('\n')

  it('hunts a commit that changed what the setup installs when the setup fails again for a reason that is not the network, and says it is a setup failure', async () => {
    const repo = mainRepo([{ subject: 'build(deps): bump playwright (#81)', files: ['pnpm-lock.yaml'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'build(deps): bump playwright', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, { ...redInSetup(repo, sha, { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } }), logs: { '31': UNKNOWN_PACKAGE_LOG } })
    await call('merge_queue')
    await until(() => guardOnDisk().hunt?.culprit && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toHaveLength(1)
    expect(issues()[0]!.body).toContain('Kind of failure: **setup failure, after a rerun**')
    expect(issues()[0]!.body).toContain(`changed what it installs: ${sha.slice(0, 7)}`)
    expect(issues()[0]!.body).toContain('E: Unable to locate package libwebkit-nope')
    expect(mainRedNotices()[0]!.text).toContain('(setup failure, after a rerun)')
    expect(guardOnDisk().hunt).toMatchObject({ kind: 'setup', step: 'Install WebKit', touched: [sha.slice(0, 7)] })
  })

  it('reads every line of the failing step for the network, not only its first error line (warnings come first in a real outage)', async () => {
    const repo = mainRepo([{ subject: 'build(deps): bump playwright (#81)', files: ['pnpm-lock.yaml'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'build(deps): bump playwright', updatedAt: new Date().toISOString(), reruns: {} }])
    const log = [
      '2026-10-21T04:11:03.5000000Z ##[group]Run pnpm exec playwright install --with-deps webkit',
      '2026-10-21T04:11:03.5300000Z ##[endgroup]',
      '2026-10-21T04:11:06.0000000Z W: Could not connect to archive.ubuntu.com:80 (91.189.91.82), connection timed out',
      '2026-10-21T04:11:07.9000000Z E: Unable to locate package libwebkit2gtk-4.1-0',
      '2026-10-21T04:11:08.0000000Z Failed to install browsers',
      '2026-10-21T04:11:08.0200000Z ##[error]Process completed with exit code 1.',
    ].join('\n')
    guardRuntime(repo, { ...redInSetup(repo, sha, { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } }), logs: { '31': log } })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    await polls(11)
    expect(issues()[0]!.body).toContain('E: Unable to locate package')
    expect(issues()[0]!.body).toContain('Its failing step names the network or a package source')
  })

  it('blames no commit for a setup failure that names the network, whatever the commits since the last green one changed (the 2026-10-21 403)', async () => {
    const repo = mainRepo([{ subject: 'build(deps): bump playwright (#81)', files: ['pnpm-lock.yaml'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'build(deps): bump playwright', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, redInSetup(repo, sha, { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] } }))
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    await polls(11)
    expect(reruns()).toHaveLength(1)
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure, not a commit's`)
    expect(issues()[0]!.body).toContain(`Its failing step names the network or a package source, so none of the 1 commit that changed what the setup installs (${sha.slice(0, 7)}) is blamed`)
    expect(queueOnDisk().items.filter((i: any) => i.state !== 'merged')).toEqual([])
  })

  it('does not rerun two overlapping red runs for each other for ever: each run is rerun once, then reported', async () => {
    const repo = mainRepo([
      { subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] },
      { subject: 'feat(ui): change 82 (#82)', files: ['packages/ui/src/b.ts'] },
    ])
    const [s1, s2] = repo.shas as [string, string]
    landedPr(s2, 82)
    const at = (id: number, sha: string, conclusion: string | null, attempt: number) => ({ ...mainRun(id, sha, conclusion), run_attempt: attempt, ...(conclusion === null ? { status: 'in_progress' } : {}) })
    const green = mainRun(980, repo.green, 'success')
    guardRuntime(repo, {
      branchRuns: { main: [at(991, s2, 'failure', 1), at(990, s1, 'failure', 1), green] },
      jobs: { 990: [webkitJob(31)], 991: [webkitJob(32)] },
      logs: { '31': WEBKIT_INSTALL_LOG, '32': WEBKIT_INSTALL_LOG },
      on: {
        'rerun-failed:991': { branchRuns: { main: [at(991, s2, null, 2), at(990, s1, 'failure', 1), green] } },
        'rerun-failed:990': { branchRuns: { main: [at(991, s2, 'failure', 2), at(990, s1, null, 2), green] } },
      },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    await polls(16)
    expect(reruns().map((w) => w[1]).sort()).toEqual(['990', '991'])
    expect(Object.keys(guardOnDisk().reruns).sort()).toEqual(['990', '991'])
  })

  it('reports it when GitHub refuses to rerun the job', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, { ...redInSetup(repo, sha, {}), rerunError: 'Unable to retry this workflow run because it was created over a month ago (HTTP 403)' })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    expect(issues()[0]!.body).toContain('GitHub refused to rerun the job')
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure, not a commit's`)
    expect(mainRedNotices()).toHaveLength(1)
  })

  it('reports it when the rerun has not started after the time allowed', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, redInSetup(repo, sha, {}), { PROJECT_BOARD_QUEUE_RERUN_STUCK_MS: '300' })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toHaveLength(1)
    expect(issues()[0]!.body).toMatch(/the rerun asked for at \d\d:\d\d UTC has not started/)
  })
})

describe('the main guard with overlapping failures, and when it acts again (#1259 review)', { timeout: 600_000 * SLOW }, () => {
  it('finds a second culprit that landed after the first, probing its commit without the first, and never blames a known one again', async () => {
    const repo = mainRepo([
      { subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] },
      { subject: 'feat(ui): change 82 (#82)', files: ['packages/ui/src/b.ts'] },
    ])
    const [a, c] = repo.shas as [string, string]
    seedQueue([
      { repo: R, pr: 81, lowers: [], owner: 'tester', state: 'merged', commit: a, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} },
      { repo: R, pr: 82, lowers: [], owner: 'writer', state: 'merged', commit: c, title: 'feat(ui): change 82', updatedAt: new Date().toISOString(), reruns: {} },
    ])
    const going = { ...mainRun(992, c, null), status: 'in_progress' }
    guardRuntime(repo, {
      origin: repo.origin,
      branchRuns: { main: [going, mainRun(991, a, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 991: [failedJob(31, 'verify')], 992: [failedJob(32, 'verify')] },
      probeAnswers: { [`queue/bisect-${c.slice(0, 12)}`]: 'failure' },
    })
    await call('merge_queue')
    await until(() => guardOnDisk().hunt?.culprit?.sha === a && guardOnDisk().hunt?.endedAt, 'the first culprit')
    expect(guardOnDisk().known).toEqual([{ sha: a, subject: 'feat(ui): change 81 (#81)' }])
    patchGh((s) => (s.branchRuns.main = [mainRun(992, c, 'failure'), mainRun(991, a, 'failure'), mainRun(980, repo.green, 'success')]))
    await until(() => guardOnDisk().hunt?.red === c && guardOnDisk().hunt?.endedAt, 'the second culprit')
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c, how: `the full tier failed on it with ${a.slice(0, 7)}, reported earlier, taken out` })
    const probeBranch = `queue/bisect-${c.slice(0, 12)}`
    const probed = g(repo.origin, 'rev-parse', probeBranch)
    expect(g(repo.origin, 'rev-parse', `${probed}^`)).toBe(c)
    expect(spawnSync('git', ['cat-file', '-e', `${probed}:packages/ui/src/a.ts`], { cwd: repo.origin, env: GIT_ENV }).status).not.toBe(0)
    expect(g(repo.origin, 'show', `${probed}:packages/ui/src/b.ts`)).toBe('feat(ui): change 82 (#82)')
    expect(issues().map((i) => i.title)).toEqual(['Main is red since #81 feat(ui): change 81', 'Main is red since #82 feat(ui): change 82'])

    g(repo.work, 'revert', '--no-edit', a)
    g(repo.work, 'commit', '-q', '--amend', '-m', 'revert: feat(ui): change 81 (#600)')
    const rv = g(repo.work, 'rev-parse', 'HEAD')
    g(repo.work, 'push', '-q', 'origin', 'main')
    patchGh((s) => (s.branchRuns.main = [mainRun(993, rv, 'failure'), mainRun(992, c, 'failure'), mainRun(991, a, 'failure'), mainRun(980, repo.green, 'success')]))
    await until(() => guardOnDisk().hunt?.red === rv && guardOnDisk().hunt?.endedAt, 'the third red')
    expect(guardOnDisk().hunt.culprit).toBeUndefined()
    await polls(6)
    expect(issues()).toHaveLength(3)
    expect(issues()[2]!.body).toContain(`could not be probed without ${a.slice(0, 7)}, ${c.slice(0, 7)}, reported earlier: `)
  })

  it('uses the probe branch an earlier try pushed as it is, though the checkout does not have its commit', async () => {
    const repo = mainRepo([
      { subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] },
      { subject: 'feat(ui): change 82 (#82)', files: ['packages/ui/src/b.ts'] },
    ])
    const [a, c] = repo.shas as [string, string]
    const branch = `queue/bisect-${c.slice(0, 12)}`
    const earlier = gitAsT(repo.origin, 'commit-tree', `${repo.green}^{tree}`, '-p', c, '-m', 'an earlier probe')
    g(repo.origin, 'update-ref', `refs/heads/${branch}`, earlier)
    landed(c, { green: repo.green, known: [{ sha: a, subject: 'feat(ui): change 81 (#81)' }] })
    guardRuntime(repo, {
      origin: repo.origin,
      branchRuns: { main: [mainRun(992, c, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 992: [failedJob(32, 'verify')] },
      probeAnswers: { [branch]: 'failure' },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the culprit')
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c })
    expect(g(repo.origin, 'rev-parse', branch)).toBe(earlier)
  })

  it('files and says nothing when another driver took the lease', async () => {
    const update = () => {
      throw new Error('wrote without the lease')
    }
    expect(await actOnRed({ red: { red: 'c'.repeat(40) }, culprit: null, why: 'x' }, { ref: String, update, renew: () => false })).toBe(null)
  })

  it('keeps known culprits out of the candidates, and knows what a commit still carries', () => {
    const c = (sha: string, subject: string) => ({ sha, subject, files: [] })
    const known = [{ sha: 'a', subject: 'feat: a (#81)' }]
    const { all, commits } = sortCommits([c('a', 'feat: a (#81)'), c('b', 'feat: b (#82)'), c('d', 'feat: d (#83)')], known)
    expect(commits.map((x: { sha: string }) => x.sha)).toEqual(['b', 'd'])
    expect(carried(all, known, 0)).toEqual([])
    expect(carried(all, known, 1)).toEqual(['a'])
    expect(carried(all, known, 2)).toEqual(['a'])
    expect(carried(all, [{ sha: 'z', subject: '' }], 2)).toEqual([])
  })
})

describe('the main guard does not blame a commit for a bisect probe the runner broke (#1453)', { timeout: 120_000 * SLOW }, () => {
  const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
  const installFailure = (id: number) => ({
    id,
    name: 'e2e (webkit 4/5)',
    status: 'completed',
    conclusion: 'failure',
    steps: [
      { name: 'Set up job', conclusion: 'success' },
      { name: 'Install WebKit', conclusion: 'failure' },
      { name: 'pnpm e2e (shard 4/5)', conclusion: 'skipped' },
    ],
  })
  const attempt2 = (sha: string, conclusion: string) => ({ ...probeRun(991, sha, conclusion), run_attempt: 2 })
  const rerunsOf = () => writes().filter((w) => w[0] === 'rerun-failed')
  const setup = (second: string) => {
    const repo = mainRepo(['81', '82', '83', '84'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [, c2, c3, c4] = repo.shas as [string, string, string, string]
    landed(c4)
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c4, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')], 991: [installFailure(41)] },
      logs: { '41': WEBKIT_INSTALL_LOG },
      on: {
        [`dispatch:${probe(c2)}`]: { branchRuns: { [probe(c2)]: [probeRun(991, c2, 'failure')] } },
        'rerun-failed:991': { branchRuns: { [probe(c2)]: [attempt2(c2, second)] } },
        [`dispatch:${probe(c3)}`]: { branchRuns: { [probe(c3)]: [probeRun(992, c3, 'failure')] }, jobs: { 992: [failedJob(42, 'verify')] } },
      },
    })
    return { c2, c3 }
  }

  it('ends the hunt with an issue and no culprit when a probe fails in Install WebKit twice', async () => {
    const { c2 } = setup('failure')
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt && issues().length > 0, 'the report', 60_000)
    await polls(11)
    expect(rerunsOf()).toEqual([['rerun-failed', '990'], ['rerun-failed', '991']])
    expect(guardOnDisk().hunt.culprit).toBeUndefined()
    expect(issues()).toHaveLength(1)
    expect(issues()[0]!.body).toContain(`the full tier's run on ${c2.slice(0, 7)} (a bisect step) failed in`)
    expect(issues()[0]!.body).toContain('the same way again after one rerun')
    expect(gh().dispatched).toEqual([{ ref: probe(c2), inputs: { tier: 'full' } }])
  })

  it('keeps a probe red that times out in a test step, so a commit that makes a test hang is still found', async () => {
    const repo = mainRepo(['81', '82', '83', '84'].map((n) => ({ subject: String.raw`feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [c1, c2, , c4] = repo.shas as [string, string, string, string]
    landed(c4)
    const hang = { id: 41, name: 'verify', status: 'completed', conclusion: 'timed_out', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Run pnpm verify', conclusion: 'cancelled' }] }
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c4, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')], 991: [hang] },
      on: {
        [`dispatch:${probe(c2)}`]: { branchRuns: { [probe(c2)]: [probeRun(991, c2, 'timed_out')] } },
        [`dispatch:${probe(c1)}`]: { branchRuns: { [probe(c1)]: [probeRun(992, c1, 'success')] } },
      },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the bisect', 60_000)
    expect(rerunsOf()).toEqual([['rerun-failed', '990']])
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c2 })
  })

  it('reads the rerun of a probe that passes, and goes on bisecting; a probe that fails in a test step is red', async () => {
    const { c3 } = setup('success')
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the bisect', 60_000)
    expect(rerunsOf()).toEqual([['rerun-failed', '990'], ['rerun-failed', '991']])
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c3, how: expect.stringContaining('bisected') })
  })
})

describe('the main guard blames a commit only for a test that fails again on a rerun (#1496)', { timeout: 120_000 * SLOW }, () => {
  const again = (id: number, sha: string, conclusion: string, probeBranch?: string) => ({ ...(probeBranch ? probeRun(id, sha, conclusion) : mainRun(id, sha, conclusion)), run_attempt: 2 })
  const flakyLog = 'FAIL unit tooling/fake-gh.test.ts > the shared fake gh > reads the state whole while the fake is rewriting it\nAssertionError: expected [ \'Unexpected end of JSON input\' ] to deeply equal []'
  const reruns = () => writes().filter((w) => w[0] === 'rerun-failed')
  const comments = (): { issue: number; body: string }[] => gh().comments ?? []

  it("leaves main alone when the failed job passes on its rerun, and says on the known failures issue, once, that it was intermittent", async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }, { subject: 'feat(ui): change 82 (#82)', files: ['packages/ui/src/b.ts'] }])
    const sha = repo.shas[1]!
    seedQueue([{ repo: R, pr: 82, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 82', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      logs: { '31': flakyLog },
      on: { 'rerun-failed:990': { branchRuns: { main: [again(990, sha, 'success'), mainRun(980, repo.green, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => guardOnDisk().green === sha && comments().length > 0, 'main green again, and the note')
    await polls(11)
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(gh().dispatched ?? []).toEqual([])
    expect(writes().filter((w) => w[0] === 'issue')).toEqual([])
    expect(issues()).toEqual([])
    expect(mainRedNotices()).toEqual([])
    expect(guardOnDisk().hunt ?? null).toBe(null)
    expect(comments()).toHaveLength(1)
    expect(comments()[0]).toMatchObject({ issue: 368, body: expect.stringContaining(`Intermittent failure: verify failed on main at ${sha.slice(0, 7)}`) })
    expect(comments()[0]!.body).toContain('reads the state whole while the fake is rewriting it')
  })

  it('names the issue it filed on the known failures issue when the blamed run passes later, and leaves that issue open', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 82 (#82)', files: ['packages/ui/src/b.ts'] }])
    const sha = repo.shas[0]!
    landed(sha)
    guardRuntime(repo, { branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] }, jobs: { 990: [failedJob(31, 'verify')] }, logs: { '31': flakyLog } })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the report')
    patchGh((s) => (s.branchRuns = { main: [{ ...mainRun(990, sha, 'success'), run_attempt: 3 }, mainRun(980, repo.green, 'success')] }))
    await until(() => guardOnDisk().green === sha && comments().length > 0, 'main green again, and the note')
    await polls(6)
    expect(comments()).toEqual([{ issue: 368, body: expect.stringContaining('passed when its failed jobs were rerun. Issue #501 was filed for that failure.') }])
    expect(notices().filter((e) => e.kind !== 'main-red')).toEqual([])
  })

  it('goes on to find the culprit when the failed job fails again, rerunning it once and no more', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }, { subject: 'feat(ui): change 82 (#82)', files: ['packages/ui/src/b.ts'] }])
    const [c1, c2] = repo.shas as [string, string]
    landed(c2)
    const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c2, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      logs: { '31': flakyLog },
      on: { [`dispatch:${probe(c1)}`]: { branchRuns: { [probe(c1)]: [probeRun(991, c1, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the culprit')
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c2 })
    expect(comments()).toEqual([])
  })

  it('keeps a bisect probe red on its first test failure, without a rerun: a break that fails half the time must not be passed over', async () => {
    const repo = mainRepo(['81', '82', '83', '84'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [, c2, , c4] = repo.shas as [string, string, string, string]
    const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
    landed(c4)
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c4, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')], 991: [failedJob(41, 'verify')], 992: [failedJob(42, 'verify')] },
      on: {
        [`dispatch:${probe(c2)}`]: { branchRuns: { [probe(c2)]: [probeRun(991, c2, 'failure')] } },
        [`dispatch:${probe(repo.shas[0]!)}`]: { branchRuns: { [probe(repo.shas[0]!)]: [probeRun(992, repo.shas[0]!, 'success')] } },
      },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the culprit')
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c2, how: expect.stringContaining('bisected') })
  })

  const marked = (sha: string, line: string) => ({ attempt: 1, at: '2026-10-17T08:00:00Z', what: 'x', shutdown: false, jobs: ['verify'], test: true, sha, url: null, line, flaked: true })
  const line = flakyLog.split('\n')[0]!

  it('hunts a failure that passed its rerun twice lately, from before the first of them, without another rerun, and says so', async () => {
    const repo = mainRepo(['81', '82', '83'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [c1, c2, c3] = repo.shas as [string, string, string]
    const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
    landed(c3, { reruns: { '985': marked(c2, line), '975': marked(c1, line) } })
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c3, 'failure'), mainRun(985, c2, 'success'), mainRun(975, c1, 'success'), mainRun(970, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')], 991: [failedJob(41, 'verify')], 992: [failedJob(42, 'verify')] },
      logs: { '31': flakyLog },
      on: {
        [`dispatch:${probe(c3)}`]: { branchRuns: { [probe(c3)]: [probeRun(992, c3, 'failure')] } },
        [`dispatch:${probe(c1)}`]: { branchRuns: { [probe(c1)]: [probeRun(991, c1, 'failure')] } },
      },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt && issues().length > 0, 'the culprit')
    expect(reruns()).toEqual([])
    expect(Object.values(guardOnDisk().reruns).map((r: any) => r.counted)).toEqual([true, true])
    expect(guardOnDisk().hunt.culprit).toMatchObject({ sha: c1, how: expect.stringContaining('bisected') })
    expect(guardOnDisk().hunt.green).toBe(repo.green)
    expect(issues()[0]!.body).toContain('The same test failed 3 times on main within its last 20 runs')
  })

  it('reports a test failure whose rerun failed in setup as neither confirmed nor cleared, and hunts nothing', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    const installFailure = { id: 41, name: 'verify', status: 'completed', conclusion: 'failure', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Install WebKit', conclusion: 'failure' }, { name: 'pnpm test', conclusion: 'skipped' }] }
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      logs: { '31': flakyLog, '41': WEBKIT_INSTALL_LOG },
      on: { 'rerun-failed:990': { branchRuns: { main: [again(990, sha, 'failure'), mainRun(980, repo.green, 'success')] }, jobs: { 990: [installFailure] } } },
    })
    await call('merge_queue')
    await until(() => issues().length > 0, 'the report')
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(guardOnDisk().hunt.culprit).toBeUndefined()
    expect(issues()[0]!.body).toContain('neither confirmed nor cleared')
    expect(issues()[0]!.body).toContain(line)
  })

  it('runs the red commit itself before blaming a failure that was counted, and blames nothing when it passes', async () => {
    const repo = mainRepo(['81', '82', '83'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [c1, c2, c3] = repo.shas as [string, string, string]
    const probe = (sha: string) => `queue/bisect-${sha.slice(0, 12)}`
    landed(c3, { reruns: { '985': marked(c2, line), '975': marked(c1, line) } })
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c3, 'failure'), mainRun(985, c2, 'success'), mainRun(975, c1, 'success'), mainRun(970, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      logs: { '31': flakyLog },
      on: { [`dispatch:${probe(c3)}`]: { branchRuns: { [probe(c3)]: [probeRun(991, c3, 'success')] } } },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt && issues().length > 0, 'the report')
    expect(gh().dispatched).toHaveLength(1)
    expect(guardOnDisk().hunt.culprit).toBeUndefined()
    expect(issues()[0]!.body).toContain('it is intermittent')
    expect(issues()[0]!.body).toContain('No commit is blamed')
  })

  it('counts a failure only by the test it names, and by the whole of its name', () => {
    const runs = Array.from({ length: 25 }, (_, i) => ({ id: 1000 - i }))
    const flake = (text: string, extra = {}) => ({ flaked: true, jobs: ['verify'], line: text, ...extra })
    const earlier = (reruns: Record<string, unknown>, text: string) => earlierFlakes({ reruns, runs, line: ` First failure: ${text}` })
    const same = 'FAIL unit tooling/a.test.ts > waits 5s for the lock'
    expect(earlier({ 999: flake(`${same} 120ms`) }, `${same} 133ms`)).toEqual(['999'])
    expect(earlier({ 999: flake('FAIL unit tooling/a.test.ts > waits 5s for the other 120ms') }, `${same} 133ms`)).toEqual([])
    const bare = 'Process completed with exit code 1.'
    expect(earlier({ 999: flake(bare), 998: flake(bare) }, bare)).toEqual([])
    expect(earlier({ 999: flake(same, { counted: true }), 998: flake(same) }, same)).toEqual(['998'])
    expect(earlier({ 981: flake(same) }, same)).toEqual(['981'])
    expect(earlier({ 980: flake(same) }, same)).toEqual([])
    expect(earlier({ 999: flake(same, { jobs: ['verify (vitest 1/3)'] }), 998: flake(same, { jobs: ['verify (vitest 2/3)'] }) }, same).sort()).toEqual(['998', '999'])
  })

  it('starts the hunt at the newest clean green run older than the window, else the oldest one', () => {
    const run = (id: number, conclusion = 'success') => ({ id, status: 'completed', conclusion, headSha: `sha${id}` })
    const runs = Array.from({ length: 24 }, (_, i) => run(1000 - i))
    expect(cleanGreen({ runs, reruns: { 980: { flaked: true } } })).toBe('sha979')
    expect(cleanGreen({ runs, reruns: {} })).toBe('sha980')
    expect(cleanGreen({ runs: runs.slice(0, 5), reruns: {} })).toBe('sha996')
    expect(cleanGreen({ runs: [run(1, 'failure')], reruns: {} })).toBeNull()
  })

  it('reports a failure it could not confirm when GitHub refuses the rerun', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      rerunError: 'Unable to retry this workflow run because it was created over a month ago (HTTP 403)',
    })
    await call('merge_queue')
    await until(() => issues().length > 0, 'the report')
    expect(issues()[0]!.body).toContain('it is a test failure')
    expect(issues()[0]!.body).toContain('GitHub refused to rerun the job')
  })
})


describe('only one instance guards main, the one with work of its own (#2087)', { timeout: 120_000 * SLOW }, () => {
  const NOW = Date.parse('2026-11-06T20:00:00Z')
  const hour = 3600_000
  const merged = (hoursAgo: number, commit = 'aaa') => ({ state: 'merged', commit, updatedAt: new Date(NOW - hoursAgo * hour).toISOString() })
  const reruns = () => writes().filter((w) => w[0] === 'rerun-failed')
  const dataDirOnDisk = () => join(root, 'data', 'app-data', 'p1', 'project-board')

  it('guards for queued work, a batch, a hunt of its own, or a landing in the last hours; for nothing else', () => {
    const none = { items: [], batches: [], guard: {} }
    expect(guardDrives(none, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, items: [merged(30)] }, NOW)).toMatchObject({ drives: false, why: expect.stringContaining('landed nothing lately') })
    expect(guardDrives({ ...none, items: [{ state: 'closed', updatedAt: new Date(NOW).toISOString() }] }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, items: [merged(2)] }, NOW)).toMatchObject({ drives: true })
    for (const state of ['waiting', 'ci']) expect(guardDrives({ ...none, items: [{ state }] }, NOW)).toMatchObject({ drives: true })
    const attention = (hoursAgo: number) => ({ state: 'attention', updatedAt: new Date(NOW - hoursAgo * hour).toISOString() })
    expect(guardDrives({ ...none, items: [attention(1)] }, NOW)).toMatchObject({ drives: true })
    expect(guardDrives({ ...none, items: [attention(5)] }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, items: [{ ...attention(5), attentionAt: new Date(NOW - hour).toISOString() }] }, NOW)).toMatchObject({ drives: true })
    expect(guardDrives({ ...none, batches: [{ state: 'ci', members: [] }] }, NOW)).toMatchObject({ drives: true })
    const red = 'a'.repeat(40)
    expect(guardDrives({ ...none, guard: { hunt: { red, run: 7 } } }, NOW)).toEqual({ drives: true, why: "it is hunting the commit that turned main's red aaaaaaa (run 7)" })
    expect(guardDrives({ ...none, guard: { hunt: { red, run: 7, endedAt: 'x', issue: 5, revert: { pr: 4 } }, blamed: [{ red, run: 1, endedAt: new Date(NOW - hour).toISOString(), issue: 5 }] } }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, guard: { acting: { red: 'b'.repeat(40) } } }, NOW)).toEqual({ drives: true, why: "it is filing an issue for main's red bbbbbbb" })
    expect(guardDrives({ ...none, items: [merged(4)], guard: { reruns: { 5: { at: new Date(NOW - hour).toISOString() } } } }, NOW)).toMatchObject({ drives: true })
    expect(guardDrives({ ...none, items: [merged(30)], guard: { reruns: { 5: { at: new Date(NOW - 20 * hour).toISOString() } } } }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, items: [merged(3.5)], guard: { pending: true, pendingShas: ['aaa'] } }, NOW)).toMatchObject({ drives: true, why: expect.stringContaining('still going') })
    expect(guardDrives({ ...none, items: [merged(3.5)], guard: { pending: false, pendingShas: [] } }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, items: [merged(30)], guard: { pending: true, pendingShas: ['aaa'] } }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, items: [merged(20)], guard: { pending: true, pendingShas: ['bbb'] } }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, items: [merged(20)], guard: { pending: true } }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives({ ...none, items: [{ state: 'merged' }, merged(1)] }, NOW)).toMatchObject({ drives: true })
    expect(guardDrives({ ...none, items: [{ state: 'attention', queuedAt: new Date(NOW - 5 * hour).toISOString(), updatedAt: new Date(NOW).toISOString() }] }, NOW)).toMatchObject({ drives: false })
    expect(guardDrives(none, NOW, true)).toMatchObject({ drives: true })
    expect(guardDrives({ ...none, items: [{ state: 'waiting' }] }, NOW, false)).toMatchObject({ drives: false })
  })

  const redRun = (repo: ReturnType<typeof mainRepo>, sha: string) => ({
    branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
    jobs: { 990: [failedJob(31, 'verify')] },
  })
  const oneCommit = () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    return { repo, sha: repo.shas[0]! }
  }
  const seedOld = (sha: string) => seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: '2026-10-01T00:00:00Z', reruns: {} }])

  it('stays passive on a red main when it landed nothing lately: no rerun, no hunt, no issue, and the app is not held for it', async () => {
    const { repo, sha } = oneCommit()
    seedOld(sha)
    guardRuntime(repo, redRun(repo, sha))
    await call('merge_queue')
    await until(() => !!guardOnDisk().passive, 'the passive mark')
    await polls(12)
    expect(reruns()).toEqual([])
    expect(writes().filter((w) => ['pr-create', 'issue', 'dispatch', 'branch'].includes(w[0]))).toEqual([])
    expect(guardOnDisk().hunt ?? null).toBe(null)
    expect(guardOnDisk().passive.why).toContain('landed nothing lately')
    expect(queueBusy(queueOnDisk())).toBe(null)
    expect(ghCalls().filter((a) => a.join(' ').includes('/actions/workflows/build.yml/runs'))).toEqual([])
  })

  it('guards again when a person says so, or it lands something, without a restart', async () => {
    const { repo, sha } = oneCommit()
    seedOld(sha)
    guardRuntime(repo, redRun(repo, sha))
    await call('merge_queue')
    await until(() => !!guardOnDisk().passive, 'the passive mark')
    writeFileSync(join(dataDirOnDisk(), 'queue-driver.json'), JSON.stringify({ drive: true }))
    await until(() => reruns().length > 0, 'the guard at work')
    expect(guardOnDisk().passive).toBeUndefined()
    expect(reruns()).toEqual([['rerun-failed', '990']])
  })

  it('stays passive though it landed a moment ago when the data folder says it does not drive', async () => {
    const { repo, sha } = oneCommit()
    landed(sha)
    mkdirSync(dataDirOnDisk(), { recursive: true })
    writeFileSync(join(dataDirOnDisk(), 'queue-driver.json'), JSON.stringify({ drive: false }))
    guardRuntime(repo, redRun(repo, sha))
    await call('merge_queue')
    await until(() => !!guardOnDisk().passive, 'the passive mark')
    await polls(8)
    expect(reruns()).toEqual([])
    expect(guardOnDisk().passive.why).toContain('queue-driver.json')
  })
  it('guards on {"drive": true} though nothing was ever landed here and nothing is stored: a merge made by hand is still answered for', async () => {
    const { repo, sha } = oneCommit()
    mkdirSync(dataDirOnDisk(), { recursive: true })
    writeFileSync(join(dataDirOnDisk(), 'queue-driver.json'), JSON.stringify({ drive: true }))
    guardRuntime(repo, redRun(repo, sha))
    await call('merge_queue')
    await until(() => reruns().length > 0, 'the guard at work')
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(guardOnDisk().passive).toBeUndefined()
  })

  it('writes down which commits main\'s unfinished runs are for, so a pending run is waited for only by the instance that landed it', async () => {
    const { repo, sha } = oneCommit()
    landed(sha)
    guardRuntime(repo, { branchRuns: { main: [mainRun(991, sha, null), mainRun(980, repo.green, 'success')] } })
    await call('merge_queue')
    await until(() => guardOnDisk().pending === true, 'the guard step')
    expect(guardOnDisk().pendingShas).toEqual([sha])
  })

  it('says in merge_queue whether this instance guards, why, and how to change it, and refreshes a reason that stopped applying', async () => {
    const { repo, sha } = oneCommit()
    seedOld(sha)
    guardRuntime(repo, redRun(repo, sha))
    const first = await call('merge_queue')
    await until(() => !!guardOnDisk().passive, 'the passive mark')
    expect(first.data.guard).toMatchObject({ state: 'passive', why: expect.stringContaining('landed nothing lately') })
    expect(first.text).toContain('Main guard: passive (it holds no queued work and landed nothing lately).')
    expect(first.text).toContain('two instances that both landed lately both guard')
    expect(first.text).toContain('"drive": false')
    mkdirSync(dataDirOnDisk(), { recursive: true })
    writeFileSync(join(dataDirOnDisk(), 'queue-driver.json'), JSON.stringify({ drive: false }))
    await until(() => String(guardOnDisk().passive?.why).includes('queue-driver.json'), 'the reason refreshed')
    const told = await call('merge_queue')
    expect(told.data.guard).toMatchObject({ state: 'passive', drive: false })
  })

})
