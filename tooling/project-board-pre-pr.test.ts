import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ownProcesses } from '../packages/agent-host/src/process.test-helpers.js'
import { eventually, SLOW } from './test-timing.js'
import { CHECKS } from '../scripts/pre-pr.mjs'
import { g, githubStandIn } from './git-fixture.test-helpers.js'
import { type State, agent, call, commit, gh, patchState, pr, ref, root, rt, runtime, useBoardApp, writes } from './project-board-contribute.test-helpers.js'

useBoardApp()

function prePrCheckout() {
  const { work } = githubStandIn(root)
  commit(work, 'a.txt', 'a\n', 'base')
  g(work, 'checkout', '-q', '-b', 'feat/low')
  const low = commit(work, 'b.txt', 'b\n', 'low')
  g(work, 'checkout', '-q', '-b', 'feat/tools')
  const tools = commit(work, 'c.txt', 'c\n', 'tools')
  g(work, 'push', '-q', 'origin', 'main', 'feat/low', 'feat/tools')
  g(work, 'checkout', '-q', 'main')
  mkdirSync(join(work, 'scripts'))
  writeFileSync(
    join(work, 'scripts/pre-pr.mjs'),
    [
      "import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'",
      "import { execFileSync, spawn } from 'node:child_process'",
      "import { join } from 'node:path'",
      "const refs = execFileSync('git', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/centralu-pre-pr'], { encoding: 'utf8' }).trim().split('\\n')",
      "appendFileSync(join(process.cwd(), '..', 'pre-pr-calls.jsonl'), JSON.stringify({ args: process.argv.slice(2), refs, script: import.meta.url }) + '\\n')",
      "const answer = join(process.cwd(), '..', 'pre-pr-answer.json')",
      "const hang = existsSync(answer) ? JSON.parse(readFileSync(answer, 'utf8')).hangMs : 0",
      "if (hang && !process.argv.includes('--cleanup')) {",
      "  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })",
      "  writeFileSync(join(process.cwd(), '..', 'pre-pr-grandchild.pid'), String(child.pid))",
      "  const end = Date.now() + hang",
      "  while (Date.now() < end && !existsSync(join(process.cwd(), '..', 'pre-pr-go'))) await new Promise((r) => setTimeout(r, 20))",
      "  child.kill()",
      "}",
      "process.stdout.write('progress on stdout\\n' + (existsSync(answer) ? readFileSync(answer, 'utf8') : 'not json') + '\\n')",
    ].join('\n'),
  )
  g(work, 'add', 'scripts')
  g(work, 'commit', '-q', '-m', 'pre-pr')
  g(work, 'push', '-q', 'origin', 'main')
  writeFileSync(join(work, 'scripts/pre-pr.mjs'), "process.stdout.write(JSON.stringify({ error: 'the checkout copy of pre-pr ran' }) + '\\n')\n")
  return { work, low, tools }
}
const prePrCalls = () => (existsSync(join(root, 'pre-pr-calls.jsonl')) ? readFileSync(join(root, 'pre-pr-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; refs: string[]; script: string }) : [])
const copyOf = (url: string) => /^(.*?cc-board-pre-pr-[^\\/]+)/.exec(fileURLToPath(url))![1]!
const prePrAnswers = (a: unknown) => writeFileSync(join(root, 'pre-pr-answer.json'), JSON.stringify(a))
const spaceOf = (args: string[]) => /^(refs\/centralu-pre-pr\/[^/]+)\/feat\/tools$/.exec(args[args.indexOf('--head') + 1]!)![1]!
const passedAll = (heads: number) => ['lint on the changed files and their importers', `tsc at ${heads} head(s)`, 'no orphans', 'no dependency errors', 'the repository-wide guards', 'no new test passes without the change']

const PR_PLAIN = {
  title: 'feat(apps): add contribution tools to the board',
  head: 'feat/tools',
  why: 'Procedure errors.',
  whatChanged: 'Tools.',
  verified: 'Tests.',
  situationsChecked: 'Two at once: each call opens its own.',
  usability: 'n/a',
  notExercised: 'The packaged app.',
  plannedNotBuilt: 'None',
  closes: { none: 'Refs #386' },
}

describe('open_pr runs pnpm pre-pr before it opens anything', { timeout: 60_000 * SLOW }, () => {
  it('refuses with what pre-pr found, sending nothing, on the pushed head fetched under refs of its own', async () => {
    const c = prePrCheckout()
    prePrAnswers({ ok: false, findings: [{ check: 'revert', message: 'a.test.ts: "x" passes without the change' }, { check: 'tsc', message: 'tsc fails at feat/low' }], notes: ['1 test fails without the change'], heads: [], head: c.tools })
    const tracking = g(c.work, 'for-each-ref', 'refs/remotes')
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(r.isError).toBe(true)
    expect(r.text).toBe(
      'Not opened: pnpm pre-pr found 2 problem(s) on feat/tools; nothing was sent to GitHub. Fix them and push, or give prePrExempt (one check) or skipPrePr (all) with the reason they stand.\n' +
        '[revert] a.test.ts: "x" passes without the change\n[tsc] tsc fails at feat/low\nNotes:\n1 test fails without the change',
    )
    expect(writes()).toEqual([])
    const [run] = prePrCalls()
    const ns = spaceOf(run!.args)
    expect(run!.args).toEqual(['--json', '--no-fetch', '--run-id', ns.split('/').pop(), '--remote', 'origin', '--limit', '1680', '--head', `${ns}/feat/tools`, '--base', `${ns}/main`, '--main', `${ns}/main`])
    expect(run!.refs).toContain(`${ns}/feat/tools ${c.tools}`)
    await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(spaceOf(prePrCalls()[1]!.args)).not.toBe(ns)
    expect(g(c.work, 'for-each-ref', 'refs/centralu-pre-pr')).toBe('')
    expect(g(c.work, 'for-each-ref', 'refs/remotes')).toBe(tracking)
  })

  it("runs main's pre-pr as just fetched, not the checkout's older copy, from a folder of its own that it removes", async () => {
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools })
    const newer = join(root, 'newer')
    g(root, 'clone', '-q', join(root, 'origin.git'), newer)
    g(newer, 'config', 'user.name', 'Tester')
    g(newer, 'config', 'user.email', 'tester@example.test')
    g(newer, 'config', 'commit.gpgsign', 'false')
    const script = readFileSync(join(newer, 'scripts/pre-pr.mjs'), 'utf8')
    writeFileSync(join(newer, 'scripts/pre-pr.mjs'), `${script}\nappendFileSync(join(process.cwd(), '..', 'pre-pr-newer'), 'ran')\n`)
    g(newer, 'commit', '-q', '-am', 'a newer pre-pr')
    g(newer, 'push', '-q', 'origin', 'main')
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(r.isError, r.text).toBe(false)
    const [run] = prePrCalls()
    const ran = fileURLToPath(run!.script)
    expect(ran).not.toContain(c.work)
    expect(existsSync(join(root, 'pre-pr-newer'))).toBe(true)
    expect(readFileSync(join(c.work, 'scripts/pre-pr.mjs'), 'utf8')).toContain('the checkout copy of pre-pr ran')
    expect(existsSync(copyOf(run!.script))).toBe(false)
    expect(g(c.work, 'status', '--porcelain')).toBe('M scripts/pre-pr.mjs')
    expect(g(c.work, 'for-each-ref', 'refs/centralu-pre-pr')).toBe('')
  })

  it('says so, running nothing, when main has no pre-pr script', async () => {
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    const r = await runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main', script: 'scripts/not-there.mjs' })
    expect(r).toEqual({ ran: false, why: 'main on origin has no scripts/not-there.mjs', refsLeft: [] })
    expect(prePrCalls()).toEqual([])
    expect(g(c.work, 'for-each-ref', 'refs/centralu-pre-pr')).toBe('')
  })

  it('runs a script at the root of the repository, with the tree it sits in', async () => {
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools })
    writeFileSync(join(c.work, 'check.mjs'), g(c.work, 'show', 'main:scripts/pre-pr.mjs'))
    g(c.work, 'add', 'check.mjs')
    g(c.work, 'commit', '-q', '-m', 'a script at the root')
    g(c.work, 'push', '-q', 'origin', 'main')
    const r = await runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main', script: 'check.mjs' })
    expect(r.ran, r.why).toBe(true)
    const [run] = prePrCalls()
    expect(fileURLToPath(run!.script)).toBe(join(copyOf(run!.script), 'files', 'check.mjs'))
    expect(existsSync(copyOf(run!.script))).toBe(false)
  })

  it('writes this app\'s folder from main beside the script\'s, for the rules they share (#2906)', async () => {
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    mkdirSync(join(c.work, '.centralu/apps/project-board'), { recursive: true })
    writeFileSync(join(c.work, '.centralu/apps/project-board/rules.mjs'), `export const answer = ${JSON.stringify({ ok: true, findings: [], notes: ['the shared rules ran'], heads: [], head: c.tools })}\n`)
    writeFileSync(join(c.work, 'scripts/pre-pr.mjs'), "import { answer } from '../.centralu/apps/project-board/rules.mjs'\nprocess.stdout.write(JSON.stringify(answer) + '\\n')\n")
    g(c.work, 'add', '.centralu', 'scripts')
    g(c.work, 'commit', '-q', '-m', 'rules shared with the app')
    g(c.work, 'push', '-q', 'origin', 'main')
    const r = await runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main' })
    expect(r.ran, r.why).toBe(true)
    expect(r.notes).toEqual(['the shared rules ran'])
  })

  it('answers that the script could not be written out, with its refs removed, instead of throwing', async () => {
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    const r = await runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main', script: 'scripts/bad\0name.mjs' })
    expect(r.ran).toBe(false)
    expect(r.why).toMatch(/^scripts\/bad\0name\.mjs of main on origin could not be written out to run: /)
    expect(r.refsLeft).toEqual([])
    expect(g(c.work, 'for-each-ref', 'refs/centralu-pre-pr')).toBe('')
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith(`cc-board-pre-pr-${process.pid}-`))).toEqual([])
  })

  it("removes the copies of main's script that a killed call left in the temporary folder, and only those of processes that ended", async () => {
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools })
    const ended = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout
    const left = join(tmpdir(), `cc-board-pre-pr-${ended}-left`)
    const running = join(tmpdir(), `cc-board-pre-pr-${process.pid}-running`)
    mkdirSync(join(left, 'files'), { recursive: true })
    mkdirSync(running)
    try {
      const r = await runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main' })
      expect(r.ran).toBe(true)
      expect(existsSync(left)).toBe(false)
      expect(existsSync(running)).toBe(true)
    } finally {
      rmSync(left, { recursive: true, force: true })
      rmSync(running, { recursive: true, force: true })
    }
  })

  it('checks every pull request under a stacked one, and says in Verified that it passed', async () => {
    const c = prePrCheckout()
    patchState((s) => (s.prs['5'] = pr(5, { headRefName: 'feat/low', baseRefName: 'main' })))
    prePrAnswers({ ok: true, findings: [], notes: [], passed: passedAll(2), heads: [{ sha: c.low }, { sha: c.tools }], head: c.tools })
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, base: 'feat/low', path: c.work })
    expect(r.isError, r.text).toBe(false)
    const args = prePrCalls()[0]!.args
    const ns = spaceOf(args)
    expect(args).toEqual(['--json', '--no-fetch', '--run-id', ns.split('/').pop(), '--remote', 'origin', '--limit', '1680', '--head', `${ns}/feat/tools`, '--base', `${ns}/feat/low`, '--main', `${ns}/main`, '--stack', `${ns}/feat/low`])
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain(`## Verified\n\nTests.\n\n\`pnpm pre-pr\` passed at ${c.tools.slice(0, 10)}: lint on the changed files and their importers, tsc at 2 head(s), no orphans, no dependency errors, the repository-wide guards, no new test passes without the change.`)
  })

  it('writes the tier pre-pr answers into Verified and labels the pull request with it (#1259)', async () => {
    const c = prePrCheckout()
    const line = 'Tier: deep, from `packages/protocol/src/a.ts` (protocol); the other files: 1 auto.'
    prePrAnswers({ ok: true, findings: [], notes: [], passed: passedAll(1), heads: [{ sha: c.tools }], head: c.tools, tier: { name: 'deep', line, because: ['packages/protocol/src/a.ts'] } })
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toContain('Labelled tier:deep.')
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain(`no new test passes without the change.\n${line}`)
    const label = writes().find((w) => w.args[3] === 'repos/ijun17/centralu/issues/900/labels')!
    expect(JSON.parse(label.stdin!)).toEqual({ labels: ['tier:deep'] })
    expect(gh.state<State>().statuses).toEqual({ [c.tools]: [{ state: 'success', context: 'pre-pr', description: 'tier:deep; passed' }] })
  })

  it('opens the pull request when GitHub refuses the tier label, and says how to add it', async () => {
    const c = prePrCheckout()
    patchState((s) => (s.labelsRefused = true))
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [{ sha: c.tools }], head: c.tools, tier: { name: 'light', line: 'Tier: light, from `a.ts` (no rule matches: light).', because: ['a.ts'] } })
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toMatch(/^Opened #900 /)
    expect(r.text).toContain('Add the label yourself: gh pr edit 900 --add-label tier:light.')
  })

  it('opens the pull request when GitHub refuses the pre-pr status, and says to run pre_pr for it', async () => {
    const c = prePrCheckout()
    patchState((s) => (s.statusRefused = true))
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [{ sha: c.tools }], head: c.tools, tier: { name: 'light', line: 'Tier: light.', because: [] } })
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toMatch(/^Opened #900 /)
    expect(r.text).toMatch(/The pre-pr status was not posted: .*Resource not accessible by integration.* queue_merge asks for it; run pre_pr on #900, which posts it\./)
    expect(gh.state<State>().statuses).toBeUndefined()
  })

  it('opens without it only with a stated reason, which goes into Verified', async () => {
    const c = prePrCheckout()
    prePrAnswers({ ok: false, findings: [{ check: 'tsc', message: 'x' }], notes: [], heads: [], head: c.tools })
    runtime()
    const blank = await call('open_pr', { ...PR_PLAIN, path: c.work, skipPrePr: '  ' })
    expect(blank.text).toBe('Not opened: skipPrePr needs the reason the checks are skipped; it goes into the description.')
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work, skipPrePr: 'The new test guards a Windows path that this branch only documents.' })
    expect(r.isError, r.text).toBe(false)
    expect(prePrCalls()).toEqual([])
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain('Tests.\n\n`pnpm pre-pr` was not run: The new test guards a Windows path that this branch only documents.')
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain('only documents.\nTier: deep (pnpm pre-pr was not run, so the paths were not judged).')
    expect(JSON.parse(writes().find((w) => w.args[3] === 'repos/ijun17/centralu/issues/900/labels')!.stdin!)).toEqual({ labels: ['tier:deep'] })
    expect(gh.state<State>().statuses).toEqual({ ['e'.repeat(40)]: [{ state: 'success', context: 'pre-pr', description: 'tier:deep; skipped: The new test guards a Windows path that this branch only documents.' }] })
  })

  it.each([
    ['open_pr', {}, /^Not opened: /],
    ['open_pr', { skipPrePr: 'Checked by hand.' }, /^Not opened: /],
    ['pre_pr', {}, /^No pre-pr status on #7: /],
  ] as const)('%s with %j refuses a change that adds a private word, naming where in its answer only, before pre-pr runs (#2787)', async (tool, extra, prefix) => {
    const c = prePrCheckout()
    g(c.work, 'checkout', '-q', '-f', 'main')
    writeFileSync(join(c.work, 'old name.txt'), 'one\ntwo\nMoonbase was here\nfour\n')
    writeFileSync(join(c.work, 'gone.txt'), 'the moonbase\n')
    writeFileSync(join(c.work, 'pnpm-lock.yaml'), 'a: 1\n')
    g(c.work, 'add', 'old name.txt', 'gone.txt', 'pnpm-lock.yaml')
    g(c.work, 'commit', '-q', '-m', 'words main has already')
    g(c.work, 'push', '-q', 'origin', 'main')
    g(c.work, 'checkout', '-q', '-b', 'feat/words')
    g(c.work, 'mv', 'old name.txt', 'side-quest.txt')
    g(c.work, 'rm', '-q', 'gone.txt')
    writeFileSync(join(c.work, 'pnpm-lock.yaml'), 'moonbase: 1\n')
    writeFileSync(join(c.work, 'new.txt'), 'fine\n++ b/other.txt\nrun on MOONBASE\nmoonbases\n')
    writeFileSync(join(c.work, 'wrapped.md'), 'on the side\nquest\n')
    g(c.work, 'add', 'new.txt', 'wrapped.md', 'pnpm-lock.yaml')
    g(c.work, 'commit', '-q', '-m', 'words')
    g(c.work, 'push', '-q', 'origin', 'feat/words')
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: g(c.work, 'rev-parse', 'HEAD') })
    patchState((s) => (s.prs['7'] = pr(7, { headRefName: 'feat/words' })))
    runtime()
    await call('edit_private_words', { add: ['Moonbase', 'Side Quest'] })
    const r = await call(tool, { ...(tool === 'open_pr' ? { ...PR_PLAIN, head: 'feat/words' } : { pr: 7 }), ...extra, path: c.work })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(prefix)
    expect(r.text.split('\n').slice(1)).toEqual(['side-quest.txt (its path): "Side Quest"', 'new.txt:3: "Moonbase"', 'wrapped.md:1 (over a line break): "Side Quest"'])
    expect(r.text).toContain('on a fresh branch from the default branch, and delete the pushed branch that holds them (feat/words, or one its pull request is stacked on)')
    expect(prePrCalls()).toEqual([])
    expect(writes()).toEqual([])
    expect(g(c.work, 'for-each-ref', 'refs/centralu-added-words')).toBe('')
  })

  it('opens a stack whose lines hold no private word, though main holds one, and refuses it for a word of the pull request under it (#2787)', async () => {
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools })
    runtime()
    await call('edit_private_words', { add: ['appendFileSync', 'b'] })
    const under = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(under.text.split('\n').slice(1)).toEqual(['b.txt (its path): "b"', 'b.txt:1: "b"'])
    await call('edit_private_words', { remove: ['b'] })
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.low })
    const moved = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(moved.text).toBe(`Not opened: feat/tools moved from ${c.tools.slice(0, 7)} to ${c.low.slice(0, 7)} while it was checked, and what the new head adds was not read. Call this again.`)
    expect(writes()).toEqual([])
    const skipped = await call('open_pr', { ...PR_PLAIN, path: c.work, skipPrePr: 'Checked by hand.' })
    expect(skipped.isError, skipped.text).toBe(false)
    expect(Object.keys(gh.state<State>().statuses!)).toEqual([c.tools])
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools })
    const clean = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(clean.isError, clean.text).toBe(false)
  })

  it('refuses a path that is not on the computer the app runs on, before pre-pr runs and with nothing sent', async () => {
    prePrCheckout()
    const elsewhere = join(root, 'on-another-computer')
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: elsewhere })
    expect(r.isError).toBe(true)
    expect(r.text).toBe(
      `Not opened: The checkout ${elsewhere} is not a folder on the computer this app runs on. Leave path out to use this app's own checkout, which fetches what it reads (the pushed branches, main, the tags) from GitHub.`,
    )
    expect(prePrCalls()).toEqual([])
    expect(writes()).toEqual([])
  })

  it('opens from a checkout that has never seen the branch, pushed from another one', async () => {
    const c = prePrCheckout()
    const own = join(root, 'the-apps-own')
    g(root, 'clone', '-q', join(root, 'origin.git'), own)
    g(own, 'remote', 'set-url', 'origin', 'https://github.com/ijun17/centralu.git')
    g(own, 'config', `url.${join(root, 'origin.git')}.insteadOf`, 'https://github.com/ijun17/centralu.git')
    const session = join(root, 'the-sessions-worktree')
    g(c.work, 'worktree', 'add', '-q', session, 'feat/tools')
    const pushed = commit(session, 'd.txt', 'd\n', 'tools, later')
    g(session, 'push', '-q', 'origin', 'feat/tools')
    expect(g(own, 'rev-parse', 'refs/remotes/origin/feat/tools')).toBe(c.tools)
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [{ sha: pushed }], head: pushed, tier: { name: 'light', line: 'Tier: light.' } })
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: own })
    expect(r.isError, r.text).toBe(false)
    const [run] = prePrCalls()
    expect(run!.refs).toContain(`${spaceOf(run!.args)}/feat/tools ${pushed}`)
    expect(writes().length).toBeGreaterThan(0)
  })

  it('labels deep when pre-pr answers no tier (#1259)', async () => {
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [{ sha: c.tools }], head: c.tools })
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(r.isError, r.text).toBe(false)
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain('Tier: deep (pnpm pre-pr answered no tier, so the paths were not judged).')
    expect(JSON.parse(writes().find((w) => w.args[3] === 'repos/ijun17/centralu/issues/900/labels')!.stdin!)).toEqual({ labels: ['tier:deep'] })
  })

  it('refuses a bad title before spending minutes on pre-pr, and says when pre-pr could not run', async () => {
    const c = prePrCheckout()
    runtime()
    const title = await call('open_pr', { ...PR_PLAIN, title: 'Add tools', path: c.work })
    expect(title.data.problems.join()).toMatch(/^Title: The subject "Add tools" is not <type>/)
    expect(prePrCalls()).toEqual([])
    const broken = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(broken.isError).toBe(true)
    expect(broken.text).toMatch(/^Not opened: pnpm pre-pr did not run: scripts\/pre-pr\.mjs could not check: .*Give path \(a checkout of ijun17\/centralu\), or skipPrePr with the reason it cannot run\.$/)
    const fork = await call('open_pr', { ...PR_PLAIN, head: 'someone:feat/tools', path: c.work })
    expect(fork.text).toMatch(/^Not opened: pnpm pre-pr cannot fetch a fork's branch \(someone:feat\/tools\) here/)
    expect(writes()).toEqual([])
  })
})

describe('pre_pr runs pnpm pre-pr on a pull request as it is now and posts the pre-pr status', { timeout: 60_000 * SLOW }, () => {
  const tier = (name: string) => ({ name, line: `Tier: ${name}.`, because: [] })

  it("runs it on the pull request's head and the ones under it, posts the status on the head it ran on, and raises the tier label", async () => {
    const c = prePrCheckout()
    patchState((s) => {
      s.prs['5'] = pr(5, { headRefName: 'feat/low', baseRefName: 'main' })
      s.prs['7'] = pr(7, { headRefName: 'feat/tools', baseRefName: 'feat/low', headRefOid: c.tools, labels: [{ name: 'tier:light' }] })
    })
    prePrAnswers({ ok: true, findings: [], notes: [], passed: passedAll(2), heads: [{ sha: c.low }, { sha: c.tools }], head: c.tools, tier: tier('deep') })
    runtime()
    const r = await call('pre_pr', { pr: 7, path: c.work })
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toBe(`pnpm pre-pr passed on #7 at ${c.tools.slice(0, 7)}; posted the pre-pr status (tier:deep; passed). Labelled tier:deep, above its tier:light.`)
    const ns = spaceOf(prePrCalls()[0]!.args)
    expect(prePrCalls()[0]!.args.slice(-6)).toEqual(['--base', `${ns}/feat/low`, '--main', `${ns}/main`, '--stack', `${ns}/feat/low`])
    expect(gh.state<State>().statuses).toEqual({ [c.tools]: [{ state: 'success', context: 'pre-pr', description: 'tier:deep; passed' }] })
    expect(JSON.parse(writes().find((w) => w.args[3] === 'repos/ijun17/centralu/issues/7/labels')!.stdin!)).toEqual({ labels: ['tier:deep'] })
  })

  it('never lowers the tier label, and says so', async () => {
    const c = prePrCheckout()
    patchState((s) => (s.prs['7'] = pr(7, { headRefName: 'feat/tools', headRefOid: c.tools, labels: [{ name: 'tier:deep' }] })))
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [{ sha: c.tools }], head: c.tools, tier: tier('light') })
    runtime()
    const r = await call('pre_pr', { pr: 7, path: c.work })
    expect(r.text).toBe(`pnpm pre-pr passed on #7 at ${c.tools.slice(0, 7)}; posted the pre-pr status (tier:light; passed). Its label stays tier:deep: a label only raises, so take it off by hand if the paths now ask for less.`)
    expect(writes().map((w) => w.args[3])).toEqual([`repos/ijun17/centralu/statuses/${c.tools}`])
  })

  it("names the tier label the pull request has when it stays: a person's tier:person, or an unknown one that counts as deep", async () => {
    const c = prePrCheckout()
    for (const label of ['tier:person', 'tier:x']) {
      patchState((s) => (s.prs['7'] = pr(7, { headRefName: 'feat/tools', headRefOid: c.tools, labels: [{ name: label }] })))
      prePrAnswers({ ok: true, findings: [], notes: [], heads: [{ sha: c.tools }], head: c.tools, tier: tier('light') })
      runtime()
      const r = await call('pre_pr', { pr: 7, path: c.work })
      expect(r.text).toBe(`pnpm pre-pr passed on #7 at ${c.tools.slice(0, 7)}; posted the pre-pr status (tier:light; passed). Its label stays ${label}: a label only raises, so take it off by hand if the paths now ask for less.`)
      expect(writes().filter((w) => w.args[3] === 'repos/ijun17/centralu/issues/7/labels')).toEqual([])
    }
  })

  it('says the branch moved while it ran, and puts the status on the head it checked', async () => {
    const c = prePrCheckout()
    const read = 'f'.repeat(40)
    patchState((s) => (s.prs['7'] = pr(7, { headRefName: 'feat/tools', headRefOid: read, labels: [{ name: 'tier:light' }] })))
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [{ sha: c.tools }], head: c.tools, tier: tier('light') })
    runtime()
    const r = await call('pre_pr', { pr: 7, path: c.work })
    expect(r.data.warnings).toEqual([`#7 was at ${read.slice(0, 7)} when read, and this checked ${c.tools.slice(0, 7)}: the branch moved meanwhile. The status is on ${c.tools.slice(0, 7)}; run pre_pr again if that is not its head now.`])
    expect(Object.keys(gh.state<State>().statuses!)).toEqual([c.tools])
  })

  it('posts nothing when pre-pr finds something, or the pull request is not open', async () => {
    const c = prePrCheckout()
    patchState((s) => {
      s.prs['7'] = pr(7, { headRefName: 'feat/tools', headRefOid: c.tools })
      s.prs['8'] = pr(8, { headRefName: 'feat/tools', state: 'MERGED' })
    })
    prePrAnswers({ ok: false, findings: [{ check: 'tsc', message: 'tsc fails at feat/tools' }], notes: [], heads: [], head: c.tools })
    runtime()
    const r = await call('pre_pr', { pr: 7, path: c.work })
    expect(r.isError).toBe(true)
    expect(r.text).toBe(
      'No pre-pr status on #7: pnpm pre-pr found 1 problem(s) on feat/tools; nothing was sent to GitHub. Fix them and push, or give prePrExempt (one check) or skipPrePr (all) with the reason they stand.\n[tsc] tsc fails at feat/tools',
    )
    expect((await call('pre_pr', { pr: 8, path: c.work })).text).toBe('No pre-pr status: #8 is merged; pre_pr checks an open pull request.')
    expect(writes()).toEqual([])
  })

  it("posts a skipped status with the reason on a fork's head, and labels it deep", async () => {
    const head = 'a'.repeat(40)
    patchState((s) => (s.prs['7'] = pr(7, { headRefName: 'feat/tools', headRefOid: head, isCrossRepository: true, labels: [{ name: 'tier:light' }] })))
    runtime()
    const run = await call('pre_pr', { pr: 7 })
    expect(run.text).toBe("No pre-pr status: pnpm pre-pr cannot fetch a fork's branch (feat/tools) here. Run it in that checkout, and give skipPrePr with what it said.")
    await call('edit_private_words', { add: ['Moonbase'] })
    const leak = await call('pre_pr', { pr: 7, skipPrePr: 'Run on the Moonbase build.' })
    expect(leak.isError).toBe(true)
    expect(leak.text).toMatch(/^No pre-pr status: skipPrePr .*Moonbase/)
    expect(writes()).toEqual([])
    const r = await call('pre_pr', { pr: 7, skipPrePr: 'Run in the fork: passed at aaaaaaa.' })
    expect(r.text).toBe('pnpm pre-pr skipped for #7 at aaaaaaa; posted the pre-pr status (tier:deep; skipped: Run in the fork: passed at aaaaaaa.). Labelled tier:deep, above its tier:light.')
    expect(gh.state<State>().statuses).toEqual({ [head]: [{ state: 'success', context: 'pre-pr', description: 'tier:deep; skipped: Run in the fork: passed at aaaaaaa.' }] })
  })
})

describe('open_pr\'s pre-pr: exemptions, warnings, cancellation and time', { timeout: 120_000 * SLOW }, () => {
  const grandchild = () => (existsSync(join(root, 'pre-pr-grandchild.pid')) ? Number(readFileSync(join(root, 'pre-pr-grandchild.pid'), 'utf8')) : 0)
  let own = ownProcesses()
  const isAlive = (pid: number) => own.alive(pid)
  afterEach(() => {
    own.end([grandchild()], { signal: 'SIGTERM' })
    own = ownProcesses()
  })

  it('leaves out one check with its reason, and opens with a warning instead of refusing a branch behind main', async () => {
    const c = prePrCheckout()
    prePrAnswers({
      ok: true, findings: [], notes: [], heads: [{ sha: c.tools }], head: c.tools,
      passed: passedAll(1).slice(0, -1),
      warnings: [{ check: 'main', message: 'feat/tools does not contain main: 1 commit(s) behind.' }],
      exempted: [{ check: 'revert', reason: 'The new test guards a Windows path this branch only documents.' }],
    })
    runtime()
    const blank = await call('open_pr', { ...PR_PLAIN, path: c.work, prePrExempt: { revert: ' ' } })
    expect(blank.text).toBe('Not opened: prePrExempt.revert needs the reason that check is left out; it goes into the description.')
    const unknown = await call('open_pr', { ...PR_PLAIN, path: c.work, prePrExempt: { main: 'x' } })
    expect(unknown.isError).toBe(true)
    expect(prePrCalls()).toEqual([])
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work, prePrExempt: { revert: 'The new test guards a Windows path this branch only documents.' } })
    expect(r.isError, r.text).toBe(false)
    expect(prePrCalls()[0]!.args.slice(-2)).toEqual(['--exempt', 'revert=The new test guards a Windows path this branch only documents.'])
    expect(r.data.warnings).toEqual(['[main] feat/tools does not contain main: 1 commit(s) behind.'])
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain(
      `Tests.\n\n\`pnpm pre-pr\` passed at ${c.tools.slice(0, 10)}: lint on the changed files and their importers, tsc at 1 head(s), no orphans, no dependency errors, the repository-wide guards.\nNot run, the revert check: The new test guards a Windows path this branch only documents.\nWarning (main): feat/tools does not contain main: 1 commit(s) behind.`,
    )
  })

  it.each<string>(CHECKS)('passes an exemption from %s on to pre-pr', async (check) => {
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], passed: [], heads: [{ sha: c.tools }], head: c.tools, warnings: [], exempted: [{ check, reason: 'The reason it stands.' }] })
    runtime()
    const r = await call('open_pr', { ...PR_PLAIN, path: c.work, prePrExempt: { [check]: 'The reason it stands.' } })
    expect(r.isError, r.text).toBe(false)
    expect(prePrCalls()[0]!.args.slice(-2)).toEqual(['--exempt', `${check}=The reason it stands.`])
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain(`\`pnpm pre-pr\` passed at ${c.tools.slice(0, 10)}.\nNot run, the ${check} check: The reason it stands.`)
    expect(gh.state<State>().statuses![c.tools]![0]!.description).toBe(`tier:deep; passed without ${check}`)
  })

  it('opens nothing when the call is cancelled, and stops pre-pr\'s whole process tree and cleans up after it', async () => {
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools, hangMs: 60_000 })
    runtime()
    const abort = new AbortController()
    const outcome = rt!.call(ref, 'open_pr', { ...PR_PLAIN, path: c.work }, agent, { signal: abort.signal })
    await eventually(() => grandchild() > 0, 30_000)
    abort.abort()
    await outcome
    await eventually(() => prePrCalls().some((x) => x.args[0] === '--cleanup'), 30_000)
    const [run, cleanup] = prePrCalls()
    expect(cleanup!.args).toEqual(['--cleanup', run!.args[run!.args.indexOf('--run-id') + 1]])
    expect(cleanup!.script).toBe(run!.script)
    await eventually(() => !existsSync(copyOf(run!.script)), 30_000)
    await eventually(() => !isAlive(grandchild()), 30_000)
    await new Promise((r) => setTimeout(r, 1_500))
    expect(writes()).toEqual([])
    await eventually(() => g(c.work, 'for-each-ref', 'refs/centralu-pre-pr') === '', 30_000)
  })

  it('stops pre-pr when it runs out of time, and says a ref it could not remove instead of swallowing it', async () => {
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools, hangMs: 60_000 })
    const limitMs = 3_000
    const realTimeout = setTimeout
    let runOut: (() => void) | undefined
    const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      if (ms !== limitMs) return realTimeout(fn, ms)
      runOut = fn
      return realTimeout(() => {}, 0)
    }) as typeof setTimeout)
    const stopped = runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main', limitMs })
    try {
      await eventually(() => grandchild() > 0, 30_000)
    } finally {
      timers.mockRestore()
    }
    runOut!()
    const late = await stopped
    expect(late.ran).toBe(false)
    expect(late.why).toBe('it was stopped: it did not finish within 3 s.')
    await eventually(() => !isAlive(grandchild()), 30_000)
    expect(prePrCalls().at(-1)!.args[0]).toBe('--cleanup')
    expect(prePrCalls().at(-1)!.script).toBe(prePrCalls().at(-2)!.script)
    expect(existsSync(copyOf(prePrCalls().at(-1)!.script))).toBe(false)

    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools, hangMs: 60_000 })
    const answered = runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main' })
    await eventually(() => prePrCalls().length === 3, 30_000)
    const head = prePrCalls()[2]!.args[prePrCalls()[2]!.args.indexOf('--head') + 1]!
    const lock = join(c.work, '.git', `${head}.lock`)
    writeFileSync(lock, '')
    writeFileSync(join(root, 'pre-pr-go'), '')
    const r = await answered
    rmSync(lock)
    expect(r.ran).toBe(true)
    expect(r.refsLeft).toHaveLength(1)
    expect(r.refsLeft[0]).toMatch(new RegExp(`^${head.replace(/[/-]/g, '\\$&')} \\(.*\\); remove it with git update-ref -d `))
  })
})
