import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitWrapper } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { SLOW } from './test-timing.js'
import { g, githubStandIn } from './git-fixture.test-helpers.js'
import { guardDrives, queueBusy } from '../.centralu/apps/project-board/queue-driver.mjs'
import { mainVerdict } from '../.centralu/apps/project-board/main-guard.mjs'
import { actOnRed } from '../.centralu/apps/project-board/main-report.mjs'
import { REPO_ROOT, R, ghRun, ghPr, type Gh, ghState, appRef, root, rt, fake, runtime, call, gh, patchGh, writes, ghCalls, filesNamed, queueFile, queueOnDisk, notices, until, polls, seedQueue, landed, appTmp, forgetApp } from './project-board-queue.test-helpers.js'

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
const failedJob = (id: number, name: string) => ({ id, name, status: 'completed', conclusion: 'failure', steps: [{ name: 'pnpm test', conclusion: 'failure' }] })

function guardRuntime(repo: ReturnType<typeof mainRepo>, state?: Gh, env: Record<string, string> = {}) {
  mkdirSync(appTmp(), { recursive: true })
  const tmp = { TMPDIR: appTmp(), TEMP: appTmp(), TMP: appTmp() }
  return runtime(
    state && ghState(state),
    {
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
const landed81 = (sha: string) => seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
const guardOnDisk = () => (filesNamed(join(root, 'data'), 'merge-queue.json').length ? (queueOnDisk().guard ?? {}) : {})
const issues = (): { title: string; body: string }[] => gh().issues ?? []
const mainRedNotices = () => notices().filter((e) => e.kind === 'main-red') as unknown as { kind: string; text: string; owner: string | null; to?: string }[]

describe('the main guard reports a red main (#1259)', { timeout: 120_000 * SLOW }, () => {
  it("reads every main run: the newest red over an older green, the newest green over an older red", () => {
    const r = (id: number, sha: string, status: string, conclusion: string | null) => ({ id, headSha: sha, status, conclusion })
    expect(mainVerdict([r(4, 'd', 'in_progress', null), r(3, 'c', 'completed', 'failure'), r(2, 'b', 'completed', 'failure'), r(1, 'a', 'completed', 'success')])).toMatchObject({ green: 'a', red: { id: 3 } })
    expect(mainVerdict([r(3, 'c', 'completed', 'success'), r(2, 'b', 'completed', 'failure'), r(1, 'a', 'queued', null)])).toMatchObject({ green: 'c', red: null })
    const again = [r(3, 'c', 'in_progress', null), r(2, 'b', 'completed', 'failure'), r(1, 'a', 'completed', 'success')]
    expect(mainVerdict(again)).toMatchObject({ green: 'a', red: { id: 2 } })
    expect(mainVerdict(again, { green: 'c' })).toMatchObject({ green: 'c', red: null })
    expect(mainVerdict(again, { green: 'a', hunt: { run: 3, endedAt: 'x' } })).toMatchObject({ green: 'a', red: { id: 3 } })
    expect(mainVerdict(again, { green: 'a', hunt: { run: 3 } })).toMatchObject({ red: { id: 2 } })
    expect(mainVerdict(again, { green: 'c', hunt: { run: 3, endedAt: 'x' } })).toMatchObject({ green: 'a', red: { id: 3 } })
  })

  it('reads nothing of main while the queue has landed nothing', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    guardRuntime(repo, { branchRuns: { main: [mainRun(990, repo.shas[0]!, 'failure'), mainRun(980, repo.green, 'success')] } })
    await call('merge_queue')
    await polls(6)
    expect(ghCalls().some((a) => a.join(' ').includes('event=push'))).toBe(false)
    expect(issues()).toEqual([])
  })

  it('files one issue with the failure and what landed since, and tells the session that landed it once, after one rerun', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    landed81(sha)
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'verify')] },
      logs: { '31': 'FAIL unit packages/ui/src/a.test.ts > renders\nAssertionError: expected 1 to be 2' },
    })
    await call('merge_queue')
    await until(() => issues().length > 0 && mainRedNotices().length > 0, 'the issue and the notice')
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: verify failed`)
    expect(issues()[0]!.body).toContain('FAIL unit packages/ui/src/a.test.ts > renders')
    expect(issues()[0]!.body).toContain('Kind of failure: **test failure**')
    expect(issues()[0]!.body).toContain('It is a test failure (step "pnpm test" in verify: a test or build failure), and it failed again when its failed jobs were rerun once.')
    expect(issues()[0]!.body).toContain(`Commits since main was last fully green (${repo.green.slice(0, 7)}), oldest first; which of them reach the failed jobs is not known:\n- ${sha.slice(0, 7)} feat(ui): change 81 (#81)\n`)
    expect(issues()[0]!.body).toContain('Nothing was changed on main, and no commit is named as the cause.')
    expect(mainRedNotices()).toHaveLength(1)
    expect(mainRedNotices()[0]!.owner).toBe('tester')
    expect(mainRedNotices()[0]!.text).toContain(`Merge queue: main went red: verify failed at ${sha.slice(0, 7)} (test failure): `)
    expect(mainRedNotices()[0]!.text).toMatch(/You landed \S*#81 since main was last fully green, and it may be the cause: .* decide between a repair and a revert\. Nothing was changed on main\. \S*#501 has the failure/)
    await polls(11)
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices()).toHaveLength(1)
    expect(writes().filter((w) => w[0] === 'rerun-failed')).toEqual([['rerun-failed', '990']])
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, outcome: 'reported', issue: 501, commits: [{ sha }] })
    expect(gh().dispatched ?? []).toEqual([])
  })

  it("says so when no commit since the last green run reaches the failed job, and tells the session of the newest one", async () => {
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
    expect(issues()[0]!.title).toBe(`Main is red at ${repo.shas[0]!.slice(0, 7)}: host tests, remote Node (windows-2022 2/3) failed`)
    expect(issues()[0]!.body).toContain(`oldest first:\n- ${repo.shas[0]!.slice(0, 7)} fix(inbox): follow-ups (#85)\n`)
    expect(mainRedNotices().map((n) => n.owner)).toEqual(['tester'])
    expect(mainRedNotices()[0]!.text).toContain('No commit since the last fully green one reaches the failed jobs. You are told because you landed the newest commit of that run.')
    expect(guardOnDisk().hunt).toMatchObject({ red: repo.shas[0], outcome: 'reported', commits: [{ sha: repo.shas[0], reaches: false }] })
  })

  const keeperRepo = () =>
    mainRepo([
      { subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] },
      { subject: 'fix(desktop): change 82 (#82)', files: ['apps/desktop/src-tauri/src/keeper.rs'] },
      { subject: 'docs: change 83 (#83)', files: ['docs/a.md'] },
      { subject: 'fix(desktop): change 84 (#84)', files: ['apps/desktop/src-tauri/src/keeper.rs'] },
    ], { reach: true })

  it('marks the commits that reach the failed job, and tells each of their sessions once, with what it landed', async () => {
    const repo = keeperRepo()
    const [c1, c2, c3, c4] = repo.shas as [string, string, string, string]
    seedQueue([landedBy('ui', 81, c1), landedBy('keeper', 82, c2), landedBy('docs', 83, c3), landedBy('keeper', 84, c4)])
    guardRuntime(repo, {
      branchRuns: { main: [mainRun(990, c4, 'failure'), mainRun(980, repo.green, 'success')] },
      jobs: { 990: [failedJob(31, 'keeper e2e (linux)')] },
    })
    await call('merge_queue')
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    await polls(6)
    expect(issues()).toHaveLength(1)
    const at = (sha: string) => issues()[0]!.body.split('\n').find((l) => l.startsWith(`- ${sha.slice(0, 7)} `))
    expect([c1, c2, c3, c4].map((sha) => at(sha)?.endsWith(' **(reaches the failed jobs)**'))).toEqual([false, true, false, true])
    expect(mainRedNotices()).toHaveLength(1)
    expect(mainRedNotices()[0]).toMatchObject({ owner: 'keeper', to: 'address of keeper' })
    expect(mainRedNotices()[0]!.text).toMatch(/You landed \S*#82, \S*#84 since main was last fully green, and what it changes reaches the failed jobs/)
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

describe('the main guard only reports (#3320)', { timeout: 120_000 * SLOW }, () => {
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

  it('tells the session of every commit since the last green run when it is not known which reach the failed jobs, in one issue, and makes nothing', async () => {
    const repo = twoCommits()
    seedQueue([landedBy('first', 81, repo.shas[0]!), landedBy('newest', 82, repo.shas[1]!)])
    guardRuntime(repo, { ...redOn(repo, repo.shas[1]!), logs: { '31': 'FAIL unit packages/ui/src/a.test.ts > renders' } })
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    await polls(6)
    nothingMade(repo, 2)
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices().map((n) => [n.owner, n.to, /You landed \S*(#\d+) since/.exec(n.text)?.[1]])).toEqual([['first', 'address of first', '#81'], ['newest', 'address of newest', '#82']])
    for (const { text } of mainRedNotices()) expect(text).toContain('FAIL unit packages/ui/src/a.test.ts > renders')
  })

  it('makes nothing when no green commit is known, says why there is no list, and tells the session that landed the newest commit of the red run', async () => {
    const repo = twoCommits()
    seedQueue([landedBy('first', 81, repo.shas[0]!), landedBy('newest', 82, repo.shas[1]!)])
    guardRuntime(repo, { ...redOn(repo, repo.shas[1]!), branchRuns: { main: [mainRun(990, repo.shas[1]!, 'failure')] } })
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    await polls(6)
    nothingMade(repo, 2)
    expect(issues().map((i) => i.title)).toEqual([`Main is red at ${repo.shas[1]!.slice(0, 7)}: verify failed`])
    expect(mainRedNotices()).toHaveLength(1)
    expect(mainRedNotices()[0]).toMatchObject({ owner: 'newest', to: 'address of newest' })
    expect(issues()[0]!.body).toContain("They could not be listed: no fully green commit is known in main's last runs.")
    expect(mainRedNotices()[0]!.text).toContain('You are told because you landed the newest commit of that run.')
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
    expect(mainRedNotices()[0]!.text).toContain('(infrastructure failure)')
  })

  it('tells the session of the newest commit when those that reach were landed by hand, and leaves only the issue when all were', async () => {
    const repo = twoCommits()
    const [first, last] = repo.shas as [string, string]
    const told = async (items: Record<string, unknown>[]) => {
      const red = { red: last, jobs: ['verify'], kind: 'test', commits: [{ sha: first, subject: 'feat(ui): change 81 (#81)', reaches: true }, { sha: last, subject: 'feat(ui): change 82 (#82)', reaches: false }] }
      seedQueue(items, { acting: { red: last, found: { red, why: 'x' } } })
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
    expect(nobody).toMatchObject({ owner: null, pr: 82 })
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
      guardRuntime(repo, { branchRuns, jobs: { ...jobs, 991: [failedJob(32, 'verify')] }, issuesDown })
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
      if (then === 'red for another commit') await until(() => writes().some((w) => w[0] === 'rerun-failed' && w[1] === '991'), `the next red, stopped ${stop}`)
      await polls(6)
      await rt!.dispose({ awaitTree: true })
      forgetApp()
      expect(issues().map((i) => i.title), stop).toEqual([`Main is red at ${a.slice(0, 7)}: verify failed`])
      expect(mainRedNotices().map((n) => [n.owner, /(#50\d) has the failure/.exec(n.text)?.[1]]), stop).toEqual([['first', '#501']])
      expect(guardOnDisk().acting, stop).toBeUndefined()
    }
  })

  it("follows main's runs while GitHub refuses the issue", async () => {
    const repo = twoCommits()
    const [a, b] = repo.shas as [string, string]
    seedQueue([landedBy('first', 81, a), landedBy('newest', 82, b)])
    const going = { ...mainRun(991, b, null), status: 'in_progress' }
    const { branchRuns, jobs } = redOn(repo, a)
    guardRuntime(repo, { branchRuns: { main: [going, ...branchRuns.main] }, jobs, issuesDown: 'before' })
    await until(() => !!guardOnDisk().acting && guardOnDisk().pending === true, 'the report that waits')
    patchGh((s) => (s.branchRuns.main[0] = mainRun(991, b, 'success')))
    await until(() => guardOnDisk().pending === false, 'the end of the run')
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
    expect(guardOnDisk()).toMatchObject({ acting: { red: 'f'.repeat(40) } })
    expect(issues()).toHaveLength(1)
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
    for (const k of ['known', 'hunted']) expect(guardOnDisk(), k).not.toHaveProperty(k)
    expect(guardOnDisk().lastError).toBeUndefined()
    expect(writes().filter((w) => ['close', 'issue', 'pr-create', 'comment', 'labels'].includes(w[0]))).toEqual([])
    expect(queueOnDisk().items.find((i: { pr: number }) => i.pr === 78)).toMatchObject({ front: at })
  })

  it.each(['not rerun yet', 'rerun'])('reports a red an older board was still hunting, %s, and drops what only the hunt needed', async (when) => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    const commits = [{ sha, subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'], pos: 0 }]
    const probe = { sha, head: sha, without: [], index: 0, end: true, branch: `queue/bisect-${sha.slice(0, 12)}`, at: new Date().toISOString(), tries: 1 }
    const done = when === 'rerun' ? { reruns: { 990: { attempt: 1, at: new Date().toISOString(), what: 'x', shutdown: false, jobs: ['verify'], test: true, sha, url: null, line: '' } } } : {}
    seedQueue([landedBy('tester', 81, sha)], { green: repo.green, known: [], hunted: [], hunt: { red: sha, run: 990, jobs: ['verify'], line: '', kind: 'test', green: repo.green, all: commits, commits, good: -1, bad: null, probe }, ...done })
    const red = redOn(repo, sha)
    guardRuntime(repo, when === 'rerun' ? { ...red, branchRuns: { main: [{ ...mainRun(990, sha, 'failure'), run_attempt: 2 }, red.branchRuns.main[1]] } } : red)
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    nothingMade(repo, 1)
    expect(writes().filter((w) => w[0] === 'rerun-failed')).toHaveLength(when === 'rerun' ? 0 : 1)
    expect(guardOnDisk().hunt).toMatchObject({ outcome: 'reported', issue: 501, commits: [{ sha }] })
    for (const k of ['probe', 'good', 'all']) expect(guardOnDisk().hunt, k).not.toHaveProperty(k)
  })

  it("finishes a report an older board began: its issue is found by the red commit, though its title names a likely one", async () => {
    const repo = twoCommits()
    const [a, b] = repo.shas as [string, string]
    const red = { red: b, run: 990, jobs: ['verify'], kind: 'test', green: repo.green, commits: [{ sha: a, subject: 'feat(ui): change 81 (#81)', files: [], pos: 0 }, { sha: b, subject: 'feat(ui): change 82 (#82)', files: [], pos: 1 }] }
    seedQueue([landedBy('first', 81, a), landedBy('newest', 82, b)], { acting: { red: b, found: { red, culprit: { sha: a, subject: 'feat(ui): change 81 (#81)' }, how: 'bisected' } } })
    guardRuntime(repo, { ...redOn(repo, b), issues: [{ title: 'Main is red since #81 feat(ui): change 81', body: `The full tier on main failed at ${b}: verify.` }] })
    await until(() => !!guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices().map((n) => n.owner)).toEqual(['first', 'newest'])
    for (const { text } of mainRedNotices()) expect(text).not.toContain('undefined')
  })
})

function landedPr(commit: string, pr = 90) {
  seedQueue([{ repo: R, pr, lowers: [], owner: 'other', state: 'merged', commit, title: `change ${pr}`, updatedAt: new Date().toISOString(), reruns: {} }])
}

const WEBKIT_INSTALL_LOG = readFileSync(join(REPO_ROOT, 'tooling/fixtures/ci-log-webkit-install-403.txt'), 'utf8')
const CRATES_DNS_LOG = readFileSync(join(REPO_ROOT, 'tooling/fixtures/ci-log-crates-dns.txt'), 'utf8')
const UPLOAD_ENOTFOUND_LOG = readFileSync(join(REPO_ROOT, 'tooling/fixtures/ci-log-artifact-upload-enotfound.txt'), 'utf8')

describe("the main guard tells the runner's own failure apart (#1435)", { timeout: 120_000 * SLOW }, () => {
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
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure`)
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
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure`)
    expect(issues()[0]!.body).toContain('Kind of failure: **infrastructure failure**')
    expect(issues()[0]!.body).toContain('The step that failed first: "Install WebKit"')
    expect(issues()[0]!.body).toContain(quoted)
    expect(issues()[0]!.body).not.toContain('No files were found')
    expect(issues()[0]!.body).toContain('failed the same way again after one rerun. Rerun the job by hand, or look at the runner.')
    expect(mainRedNotices()).toHaveLength(1)
    expect(issues()[0]!.body).toContain(`- ${sha.slice(0, 7)} feat(ui): change 81 (#81)`)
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
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure`)
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'infrastructure', step: 'Fetch the crates', outcome: 'reported' })
  })

  it('says it is a test failure when the rerun fails inside the test steps', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([{ repo: R, pr: 81, lowers: [], owner: 'tester', author: 'writer', state: 'merged', commit: sha, title: 'feat(ui): change 81', updatedAt: new Date().toISOString(), reruns: {} }])
    const testFailure = { id: 32, name: 'e2e (webkit 4/5)', status: 'completed', conclusion: 'failure', steps: webkitJob(32).steps.map((s) => (s.name === 'Install WebKit' ? { ...s, conclusion: 'success' } : s.name === 'pnpm e2e (shard 4/5)' ? { ...s, conclusion: 'failure' } : s)) }
    guardRuntime(repo, {
      ...redInSetup(repo, sha, { branchRuns: { main: [secondAttempt(sha, 'failure'), mainRun(980, repo.green, 'success')] }, jobs: { 990: [testFailure] }, logs: { '32': '##[group]Run pnpm e2e\nFAIL e2e/a.spec.ts > opens\nError: expected 1 to be 2\n##[error]Process completed with exit code 1.' } }),
    })
    await call('merge_queue')
    await until(() => guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toHaveLength(1)
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: e2e (webkit 4/5) failed`)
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

  it('reports a test failure when the runner is shut down under the same job again after the rerun: it can be the commit that exhausts the runner', async () => {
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
    await until(() => guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toEqual([['rerun-failed', '990']])
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'test', outcome: 'reported' })
    expect(issues()[0]!.body).toContain('It failed again after one rerun (e2e (chromium 1/5): a lost runner), and a commit can be the cause.')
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
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure`)
    expect(issues()[0]!.body).toContain('a lost runner')
    expect(issues()[0]!.body).not.toContain('archive.spec.ts')
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'infrastructure', outcome: 'reported' })
  })

  const limitNote = { '31': [{ message: 'The job has exceeded the maximum execution time of 15 minutes.' }] }

  it('reruns a job that ran out of time in the browser install once, then reports it', async () => {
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
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure`)
    expect(issues()[0]!.body).toContain('Kind of failure: **infrastructure failure**')
    expect(issues()[0]!.body).toContain('step "Install WebKit" in e2e (webkit 4/5): a job that hit its timeout')
    expect(guardOnDisk().hunt).toMatchObject({ red: sha, kind: 'infrastructure', step: 'Install WebKit', outcome: 'reported' })
  })

  it('reports a test failure when the job ran out of time in the tests, after one rerun', async () => {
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
    await until(() => guardOnDisk().hunt?.endedAt && mainRedNotices().length > 0, 'the report')
    expect(reruns()).toHaveLength(1)
    expect(guardOnDisk().hunt).toMatchObject({ kind: 'test', outcome: 'reported' })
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
    expect(issues()[0]!.title).toBe(`Main is red at ${sha.slice(0, 7)}: an infrastructure failure`)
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

describe('the main guard and a main that stays red (#1259 review)', { timeout: 600_000 * SLOW }, () => {
  it('files and says nothing when another driver took the lease', async () => {
    const update = () => {
      throw new Error('wrote without the lease')
    }
    expect(await actOnRed({ red: { red: 'c'.repeat(40) }, why: 'x' }, { ref: String, update, renew: () => false })).toBe(null)
  })

  it.each(['fails again', 'is cancelled', 'passes'])('says nothing more when a reported run is rerun by hand and %s', async (then) => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([landedBy('tester', 81, sha)])
    const attempt = (n: number, conclusion: string | null) => ({ ...mainRun(990, sha, conclusion), run_attempt: n, ...(conclusion ? {} : { status: 'in_progress' }) })
    guardRuntime(repo, { branchRuns: { main: [mainRun(990, sha, 'failure'), mainRun(980, repo.green, 'success')] }, jobs: { 990: [failedJob(31, 'verify')] } })
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the report')
    patchGh((s) => (s.branchRuns.main[0] = attempt(3, null)))
    await until(() => guardOnDisk().pending === true, 'the rerun by hand under way')
    await polls(4)
    patchGh((s) => (s.branchRuns.main[0] = attempt(3, then === 'passes' ? 'success' : then === 'is cancelled' ? 'cancelled' : 'failure')))
    await until(() => (then === 'passes' ? guardOnDisk().green === sha : guardOnDisk().pending === false), 'its end')
    await polls(8)
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices()).toHaveLength(1)
    expect((gh().comments ?? []).map((c: { body: string }) => /Issue (#\d+) was filed/.exec(c.body)?.[1])).toEqual(then === 'passes' ? ['#501'] : [])
    if (then !== 'passes') expect(guardOnDisk().hunt).toMatchObject({ issue: 501 })
  })

  it('says nothing more when GitHub lists no run of main for a while', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    seedQueue([landedBy('tester', 81, repo.shas[0]!)])
    guardRuntime(repo, redOn(repo, repo.shas[0]!))
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the report')
    const { main } = gh().branchRuns
    patchGh((s) => (s.branchRuns.main = []))
    await polls(8)
    patchGh((s) => (s.branchRuns.main = main))
    await polls(8)
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices()).toHaveLength(1)
  })

  const cancelledJob = (id: number) => ({ id, name: 'verify', status: 'completed', conclusion: 'cancelled', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'pnpm test', conclusion: 'cancelled' }] })
  const setupJob = (id: number) => ({ id, name: 'verify', status: 'completed', conclusion: 'failure', steps: [{ name: 'Set up job', conclusion: 'failure' }] })

  it('tells the session once more when a run reported as an infrastructure failure is rerun by hand and fails in a test', async () => {
    const repo = mainRepo([{ subject: 'feat(ui): change 81 (#81)', files: ['packages/ui/src/a.ts'] }])
    const sha = repo.shas[0]!
    seedQueue([landedBy('tester', 81, sha)])
    guardRuntime(repo, { ...redOn(repo, sha), jobs: { 990: [setupJob(31)] } })
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the infrastructure report')
    patchGh((s) => Object.assign(s, { jobs: { 990: [{ ...failedJob(32, 'verify'), status: 'in_progress' }] }, branchRuns: { main: [{ ...mainRun(990, sha, null), run_attempt: 3, status: 'in_progress' }, mainRun(980, repo.green, 'success')] } }))
    await until(() => guardOnDisk().pending === true, 'the rerun by hand under way')
    await polls(4)
    expect(mainRedNotices()).toHaveLength(1)
    patchGh((s) => Object.assign(s, { jobs: { 990: [failedJob(32, 'verify')] }, branchRuns: { main: [{ ...mainRun(990, sha, 'failure'), run_attempt: 3 }, mainRun(980, repo.green, 'success')] } }))
    await until(() => mainRedNotices().length === 2, 'the test failure told')
    await polls(8)
    expect(mainRedNotices().map((n) => /\((infrastructure|test) failure\)/.exec(n.text)?.[1])).toEqual(['infrastructure', 'test'])
    expect(issues()).toHaveLength(1)
  })

  it('takes a cancelled rerun of a reported infrastructure failure for no test failure, and reports the next one that is', async () => {
    const repo = mainRepo(['81', '82'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [a, b] = repo.shas as [string, string]
    seedQueue([landedBy('first', 81, a), landedBy('second', 82, b)])
    guardRuntime(repo, { ...redOn(repo, a), jobs: { 990: [setupJob(31)], 991: [failedJob(33, 'verify')] } })
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the infrastructure report')
    patchGh((s) => ((s.jobs[990] = [cancelledJob(32)]), (s.branchRuns.main[0] = { ...mainRun(990, a, 'cancelled'), run_attempt: 3 })))
    await polls(8)
    expect(mainRedNotices()).toHaveLength(1)
    expect(guardOnDisk().hunt).toMatchObject({ red: a, kind: 'infrastructure' })
    patchGh((s) => s.branchRuns.main.unshift(mainRun(991, b, 'failure')))
    await until(() => issues().length === 2, 'the report of the test failure')
    expect(guardOnDisk().hunt).toMatchObject({ red: b, kind: 'test' })
  })

  it('reports a test failure whose rerun failed in setup though an infrastructure failure was reported before', async () => {
    const repo = mainRepo(['81', '82'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [a, b] = repo.shas as [string, string]
    seedQueue([landedBy('first', 81, a), landedBy('second', 82, b)])
    const older = [mainRun(990, a, 'failure'), mainRun(980, repo.green, 'success')]
    guardRuntime(repo, {
      branchRuns: { main: older },
      jobs: { 990: [setupJob(31)], 991: [failedJob(32, 'verify')] },
      on: { 'rerun-failed:991': { branchRuns: { main: [{ ...mainRun(991, b, 'failure'), run_attempt: 2 }, { ...older[0], run_attempt: 2 }, older[1]] }, jobs: { 990: [setupJob(31)], 991: [setupJob(33)] } } },
    })
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the infrastructure report')
    patchGh((s) => s.branchRuns.main.unshift(mainRun(991, b, 'failure')))
    await until(() => issues().length === 2, 'the second report')
    expect(issues()[1]!.body).toContain('neither confirmed nor cleared')
    expect(guardOnDisk().hunt).toMatchObject({ red: b, kind: 'test' })
  })

  it('reports a test failure that comes after an infrastructure failure was reported, and then nothing more', async () => {
    const repo = mainRepo(['81', '82', '83'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [a, b, c] = repo.shas as [string, string, string]
    seedQueue([landedBy('first', 81, a), landedBy('second', 82, b), landedBy('third', 83, c)])
    guardRuntime(repo, { branchRuns: { main: [mainRun(990, a, 'failure'), mainRun(980, repo.green, 'success')] }, jobs: { 990: [setupJob(31)], 991: [setupJob(32)], 992: [failedJob(33, 'verify')], 993: [failedJob(34, 'verify')] } })
    const reruns = () => writes().filter((w) => w[0] === 'rerun-failed').map((w) => w[1])
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the infrastructure report')
    patchGh((s) => s.branchRuns.main.unshift(mainRun(991, b, 'failure')))
    await until(() => reruns().includes('991'), 'the rerun of the second')
    await polls(8)
    expect(issues()).toHaveLength(1)
    patchGh((s) => s.branchRuns.main.unshift(mainRun(992, c, 'failure')))
    await until(() => issues().length === 2, 'the report of the test failure')
    expect(issues()[1]!.title).toBe(`Main is red at ${c.slice(0, 7)}: verify failed`)
    expect(guardOnDisk().hunt).toMatchObject({ red: c, kind: 'test' })
    patchGh((s) => s.branchRuns.main.unshift(mainRun(993, c, 'failure')))
    await until(() => reruns().includes('993'), 'the rerun of the last')
    await polls(8)
    expect(issues()).toHaveLength(2)
  })

  it('files one issue while main stays red, each red run rerun once, and another once main was green in between', async () => {
    const repo = mainRepo(['81', '82', '83'].map((n) => ({ subject: `feat(apps): change ${n} (#${n})`, files: [`packages/a${n}.ts`] })))
    const [a, b, c] = repo.shas as [string, string, string]
    seedQueue([landedBy('first', 81, a), landedBy('second', 82, b), landedBy('third', 83, c)])
    const green = mainRun(980, repo.green, 'success')
    guardRuntime(repo, { branchRuns: { main: [mainRun(990, a, 'failure'), green] }, jobs: Object.fromEntries([990, 991, 992].map((id, n) => [id, [failedJob(31 + n, 'verify')]])) })
    const reruns = () => writes().filter((w) => w[0] === 'rerun-failed').map((w) => w[1])
    await until(() => !!guardOnDisk().hunt?.endedAt, 'the report')
    patchGh((s) => s.branchRuns.main.unshift(mainRun(991, b, 'failure')))
    await until(() => reruns().includes('991'), 'the rerun of the next red')
    await polls(8)
    expect(reruns()).toEqual(['990', '991'])
    expect(issues()).toHaveLength(1)
    expect(mainRedNotices().map((n) => n.owner)).toEqual(['first'])
    patchGh((s) => (s.branchRuns.main[0] = { ...mainRun(991, b, 'success'), run_attempt: 3 }))
    await until(() => guardOnDisk().green === b, 'main green')
    patchGh((s) => s.branchRuns.main.unshift(mainRun(992, c, 'failure')))
    await until(() => issues().length === 2 && mainRedNotices().length === 2, 'the report of the new red')
    expect(issues()[1]!.body).toContain(`(${b.slice(0, 7)})`)
    expect(mainRedNotices().map((n) => n.owner)).toEqual(['first', 'third'])
  })

})

describe('the main guard reports only what fails again on a rerun (#1496)', { timeout: 120_000 * SLOW }, () => {
  const again = (id: number, sha: string, conclusion: string) => ({ ...mainRun(id, sha, conclusion), run_attempt: 2 })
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

  it('names the issue it filed on the known failures issue when the reported run passes later, and leaves that issue open', async () => {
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

  const line = flakyLog.split('\n')[0]!

  it('reports a test failure whose rerun failed in setup as neither confirmed nor cleared', async () => {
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
    expect(issues()[0]!.body).toContain('neither confirmed nor cleared')
    expect(issues()[0]!.body).toContain(line)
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
    expect(issues()[0]!.body).toContain('It is a test failure')
    expect(issues()[0]!.body).toContain('GitHub refused to rerun the job')
  })
})

describe('only one instance guards main, the one with work of its own (#2087)', { timeout: 120_000 * SLOW }, () => {
  const NOW = Date.parse('2026-11-06T20:00:00Z')
  const hour = 3600_000
  const merged = (hoursAgo: number, commit = 'aaa') => ({ state: 'merged', commit, updatedAt: new Date(NOW - hoursAgo * hour).toISOString() })
  const reruns = () => writes().filter((w) => w[0] === 'rerun-failed')
  const dataDirOnDisk = () => join(root, 'data', 'app-data', 'p1', 'project-board')

  it('guards for queued work, a batch, a report of its own, or a landing in the last hours; for nothing else', () => {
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
    expect(guardDrives({ ...none, guard: { hunt: { red, run: 7 } } }, NOW)).toMatchObject({ drives: false })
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

  it('stays passive on a red main when it landed nothing lately: no rerun, no issue, and the app is not held for it', async () => {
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

  it('says in merge_queue whether this instance guards and why, and refreshes a reason that stopped applying', async () => {
    const { repo, sha } = oneCommit()
    seedOld(sha)
    guardRuntime(repo, redRun(repo, sha))
    const first = await call('merge_queue', { all: true })
    await until(() => !!guardOnDisk().passive, 'the passive mark')
    expect(first.data.guard).toMatchObject({ state: 'passive', why: expect.stringContaining('landed nothing lately') })
    expect(first.text).toContain('Main guard: passive (it holds no queued work and landed nothing lately).')
    mkdirSync(dataDirOnDisk(), { recursive: true })
    writeFileSync(join(dataDirOnDisk(), 'queue-driver.json'), JSON.stringify({ drive: false }))
    await until(() => String(guardOnDisk().passive?.why).includes('queue-driver.json'), 'the reason refreshed')
    const told = await call('merge_queue', { all: true })
    expect(told.data.guard).toMatchObject({ state: 'passive', drive: false })
  })

})
