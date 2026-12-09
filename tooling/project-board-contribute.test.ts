import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ownProcesses } from '../packages/agent-host/src/process.test-helpers.js'
import { gitWrapper, removeFakeDir } from '../packages/agent-host/src/fake-exe.test-helpers.js'
import { ExternalApps, resultText, type AppCaller, type AppRef } from '../packages/agent-host/src/apps/external/runtime.js'
import {
  closedIssues,
  closesProblems,
  closesSection,
  commitProblems,
  englishProblems,
  fillTemplate,
  foreignBareIssueWarnings,
  multiClosingWarnings,
  normalizeWords,
  parseConventions,
  privateWordHits,
  publicTextProblems,
  subjectProblems,
  // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
} from '../.centralu/apps/project-board/rules.mjs'
// @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
import { citedPlans, planItems, planSection } from '../.centralu/apps/project-board/plan-items.mjs'
// @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
import { git, topLevel } from '../.centralu/apps/project-board/git.mjs'
import { endLeftoverFakes, fakeGh, type FakeGh } from './fake-gh.test-helpers.js'
import { SLOW } from './test-timing.js'
import { g, githubStandIn } from './git-fixture.test-helpers.js'
import { useWarmProcessTable } from '../packages/agent-host/src/os/process-table.test-helpers.js'

// The stops read the process table: one warm reader for the file, not a PowerShell per read on Windows
useWarmProcessTable()

/**
 * The project board's contribution tools (#386 step 2): comment, file_issue, open_pr, commit_check,
 * rebase_stack and the private word list. First the rules as pure functions (rules.mjs), held to
 * this repository's own documents; then the app under the real external-app runtime against a fake
 * `gh` that records every write and never reaches GitHub; rebase_stack runs real git on repositories
 * made here, with a bare one standing for GitHub's.
 */

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEMPLATE = readFileSync(join(REPO_ROOT, '.github/PULL_REQUEST_TEMPLATE.md'), 'utf8')
const CONVENTIONS_DOC = readFileSync(join(REPO_ROOT, 'docs/commit-conventions.md'), 'utf8')
const CONVENTIONS = parseConventions(CONVENTIONS_DOC)

describe('the rules for public text', () => {
  it('warns when prose attributes a bare issue number to another repository', () => {
    expect(foreignBareIssueWarnings('Fixed in other/repo #42.', 'ijun17/centralu', 'The comment')).toEqual([
      'The comment attributes bare #42 to another repository (other/repo#42). Write the reference as owner/repo#N so it cannot link here by mistake.',
    ])
    expect(foreignBareIssueWarnings('Fixed in #42.', 'ijun17/centralu')).toEqual([])
  })

  it('reads English, and lets code, quotes and addresses be in any language', () => {
    expect(englishProblems('Fold it into #406, the smaller change (Δt ≈ 3 µs) 👍')).toEqual([])
    expect(englishProblems('이것은 영어가 아닙니다. Please fold it.', 'The comment')).toEqual([
      'The comment is not in English ("이것은 영어가 아닙니다"). Write it in English; a word whose exact form matters goes in backticks or a > quote (CONTRIBUTING.md, Language).',
    ])
    expect(englishProblems('Japanese: これは日本語です')).toHaveLength(1)
    // Quoted verbatim where the exact words matter, as CONTRIBUTING.md asks
    expect(englishProblems('The button says `새 세션` and the log:\n\n```\n오류: 실패\n```\n\n> 원문 그대로\n\nhttps://ko.wikipedia.org/wiki/한글')).toEqual([])
  })

  it('finds private words whole and in any case, in code and addresses too, and never inside another word', () => {
    const words = normalizeWords(['  Moonbase ', 'moonbase', 'Side Quest', '', 'Gram'])
    expect(words).toEqual(['Gram', 'Moonbase', 'Side Quest'])
    expect(privateWordHits('Tested on the MOONBASE build', words)).toEqual(['Moonbase'])
    expect(privateWordHits('see `side-quest/config` and https://x.example/side_quest', words)).toEqual(['Side Quest'])
    expect(privateWordHits('a kilogram, programs, Moonbases', words)).toEqual([])
    expect(publicTextProblems('Ran it on the Gram.', words, 'The comment')).toEqual([
      'The comment contains a word from the private list: "Gram". Leave it out or say it in general terms.',
    ])
  })

  it('refuses attribution lines in any public text', () => {
    expect(publicTextProblems('Done.\n\nCo-Authored-By: Someone <a@b.c>\n🤖 Generated with [Claude Code](https://claude.com)', [], 'The body')).toEqual([
      'The body carries attribution lines ("Co-Authored-By: Someone <a@b.c>", "🤖 Generated with [Claude Code](https://claude.com)"). Remove them: nothing here is signed by a tool (docs/commit-conventions.md).',
    ])
  })

  it("reads this repository's commit conventions: its types, its subject length and its wrap", () => {
    expect(CONVENTIONS).toEqual({ types: ['feat', 'fix', 'refactor', 'perf', 'test', 'docs', 'style', 'build', 'ci', 'chore', 'revert'], subjectMax: 72, bodyWrap: 72 })
  })

  it.each([
    'feat(ui): let the Assistant join grid',
    'fix(agent-host): gate ask_project on trust',
    'docs: define conventional commit messages',
    'feat(protocol)!: rename turn status',
    'chore(release): 0.1.0-beta.16',
    'fix: keep VS Code links working',
  ])('accepts the subject %j', (s) => {
    expect(subjectProblems(s, CONVENTIONS)).toEqual({ problems: [], warnings: [] })
  })

  it.each([
    ['Fix the login bug', /not <type>\(<scope>\): <description>/],
    ['feature(ui): add a thing', /"feature" is not a commit type here/],
    ['fix(UI): add a thing', /scope "UI" must be lowercase/],
    ['fix(ui): Add a thing', /starts with a capital \("Add"\)/],
    ['fix(ui): add a thing.', /ends with a period/],
    ['fix(ui):  add a thing', /spaces at its start/],
    ['fix(ui): ', /description after the colon is empty/],
  ])('refuses the subject %j', (s, why) => {
    expect(subjectProblems(s, CONVENTIONS).problems.join(' ')).toMatch(why)
  })

  // The length rule at its edge: 72 passes, 73 does not, in characters rather than bytes
  it.each([70, 71, 72, 73, 74])('a subject of %i characters is %s', (n) => {
    const subject = `fix(ui): ${'ä'.repeat(n - 'fix(ui): '.length)}`
    expect([...subject]).toHaveLength(n)
    expect(subjectProblems(subject, CONVENTIONS).problems.some((p: string) => p.includes('keep it at 72 or fewer'))).toBe(n > 72)
  })

  it('warns on a description that reports instead of commanding, without refusing it', () => {
    expect(subjectProblems('fix(ui): added a guard', CONVENTIONS)).toEqual({ problems: [], warnings: ['"added" reads as a report; the description is imperative ("add", not "added" or "adds").'] })
    expect(subjectProblems('fix(ui): adds a guard', CONVENTIONS).warnings).toHaveLength(1)
    expect(subjectProblems('fix(ui): focus the composer', CONVENTIONS).warnings).toEqual([])
    expect(subjectProblems('fix(ui): bring the panel forward', CONVENTIONS).warnings).toEqual([])
  })

  it('checks a whole message: the blank second line, the wrap, and the rules for public text', () => {
    expect(commitProblems('fix(ui): keep focus\n\nThe composer lost the caret after the palette closed.\n\nRefs: #115', CONVENTIONS)).toEqual({ problems: [], warnings: [] })
    expect(commitProblems('fix(ui): keep focus\nno blank line', CONVENTIONS).problems).toEqual([
      'The second line must be blank: the subject stands alone, and the body starts after an empty line.',
    ])
    const long = commitProblems(`fix(ui): keep focus\n\n${'word '.repeat(20)}\n\n${'x'.repeat(100)}\nhttps://example.com/${'a'.repeat(80)}`, CONVENTIONS)
    expect(long.problems).toEqual([])
    expect(long.warnings).toEqual(['Body lines 3, 5 are longer than 72 characters; wrap prose at 72.'])
    expect(commitProblems('fix(ui): keep focus\n\nCo-Authored-By: Claude <noreply@anthropic.com>', CONVENTIONS).problems).toHaveLength(1)
    expect(commitProblems('fix(ui): keep focus\n\n포커스를 유지한다', CONVENTIONS).problems.join()).toMatch(/not in English/)
    expect(commitProblems('fix(ui): keep moonbase focus', CONVENTIONS, ['Moonbase']).problems.join()).toMatch(/private list: "Moonbase"/)
  })

  const SECTIONS = { why: 'Because.', whatChanged: 'This.', verified: 'Ran it.', situationsChecked: 'n/a', usability: 'n/a', notExercised: 'Windows.', plannedNotBuilt: 'None', closes: 'Closes #1' }

  it("fills this repository's pull request template, without its guidance, in its order", () => {
    const r = fillTemplate(TEMPLATE, { 'Not exercised': 'Windows.', Why: 'Because.', 'what changed': 'This.', Verified: 'Ran it.', 'situations checked': 'Two builds on one store: unchanged.', Usability: 'n/a', 'Planned, not built': 'None', closes: 'Closes #1' })
    expect(r.problems).toEqual([])
    expect(r.warnings).toEqual([])
    expect(r.body).toBe('## Why\n\nBecause.\n\n## What changed\n\nThis.\n\n## Verified\n\nRan it.\n\n## Situations checked\n\nTwo builds on one store: unchanged.\n\n## Usability\n\nn/a\n\n## Not exercised\n\nWindows.\n\n## Planned, not built\n\nNone\n\n## Closes\n\nCloses #1')
    expect(r.body).not.toMatch(/<!--/)
  })

  // #2449: #2448 wrote "2447" under Closes, and GitHub closed nothing
  const URL = (n: number) => `https://github.com/ijun17/centralu/issues/${n}`
  const described = (closes: string) => `## Why\n\nBecause.\n\n## Closes\n\n${closes}\n\n## Not exercised\n\nNothing`
  it('reads what a description closes: one issue per keyword, as GitHub links it, none in code', () => {
    expect(closedIssues('Closes #1\nfixes: #2\nResolves ijun17/centralu#3', 'ijun17/centralu')).toEqual(['#1', '#2', '#3'])
    expect(closedIssues(`Closes ${URL(4)}\nCloses owner/repo#5\nCloses #1 #6`, 'ijun17/centralu')).toEqual(['#4', 'owner/repo#5', '#1'])
    expect(closedIssues('Refs #1, part of #2\n```\nCloses #3\n```\n`Closes #4`', 'ijun17/centralu')).toEqual([])
    expect(closedIssues('CLOSES HTTPS://GITHUB.COM/IJUN17/CENTRALU/Issues/7', 'ijun17/centralu')).toEqual(['#7'])
    expect(closesSection(described('Closes #1'))).toBe('Closes #1')
    expect(closesSection('## Why\n\nCloses #1')).toBeNull()
    // Its heading as the template's are matched, CRLF as GitHub's editor writes it, and no heading read inside a code block
    expect(closesSection('## Closes:\r\n\r\nCloses #1\r\n## Next')).toBe('Closes #1')
    expect(closesSection('## Why\n\n```\n## Closes\n\nCloses #1\n```\n\n## Closes\n\nNone: a sweep\n```\n# not a heading\n```')).toBe('None: a sweep\n```\n# not a heading\n```')
    expect(closesProblems('## Closes\n\n<!-- Closes #N -->\n', '#9')).toEqual(['#9 has an empty Closes section. Write "Closes #N", one line per issue, or "None: <why it closes no issue>" (a sweep, part of #N).'])
  })

  it('refuses a Closes section that closes no issue with a keyword and gives no reason, and says how to write it', () => {
    for (const ok of ['Closes #2447', 'Fixes #1\nRefs #2', 'None: part of #2410', 'none: a sweep']) expect(closesProblems(described(ok), '#9')).toEqual([])
    for (const bad of ['2447', '#2408', 'Refs #2386 (no issue of its own)', 'None', 'None:', '`Closes #1`'])
      expect(closesProblems(described(bad), '#9')).toEqual([expect.stringContaining("#9's Closes section")])
    expect(closesProblems('## Why\n\nFixes #1', '#9')).toEqual(['#9 has no Closes section. Write "Closes #N", one line per issue, or "None: <why it closes no issue>" (a sweep, part of #N).'])
    expect(closesProblems(described('2447'), '#9')[0]).toContain('("2447") closes no issue: GitHub closes one only after a keyword.')
  })

  it('warns of a hand-written description that closes several issues after one keyword', () => {
    expect(multiClosingWarnings('## Closes\n\nCloses #2158 #2159 #2162')).toEqual(['The description says "Closes #2158 #2159 #2162": GitHub closes only #2158, not #2159, #2162. Give each issue its own keyword (Closes #2158, Closes #2159, Closes #2162).'])
    expect(multiClosingWarnings('Closes #1\nCloses #2\n\nRefs #3 #4')).toEqual([])
    // Any keyword before two or more references, in any form; not an example in a fenced block
    expect(multiClosingWarnings('Fixes #1 #2 (both) and Resolves #3, #4 in one go')).toHaveLength(2)
    expect(multiClosingWarnings(`Closes ${URL(1)} ${URL(2)}`)[0]).toContain(`GitHub closes only ${URL(1)}, not ${URL(2)}.`)
    expect(multiClosingWarnings('```\nCloses #1 #2\n```\nCloses #3')).toEqual([])
    // Nor one quoted in an inline code span, one tick or two; the same line's own keyword is still read
    expect(multiClosingWarnings('`Closes #1 #2` and ``Fixes #3, #4`` are the forms')).toEqual([])
    expect(multiClosingWarnings('`Closes #1` then Closes #2 #3')).toHaveLength(1)
  })

  it.each([undefined, '', '  ', 'N/A', 'n/a', '-', 'TBD', 'none'])('refuses "Not exercised" given as %j', (value) => {
    const r = fillTemplate(TEMPLATE, { ...SECTIONS, notExercised: value })
    expect(r.problems.join()).toMatch(/"Not exercised" is (empty|only)/)
  })

  it('takes "Nothing" for Not exercised, keeps Situations checked and Usability as the template asks, drops other headings left out, and refuses a heading it does not have', () => {
    const kept = { 'Not exercised': 'Nothing', 'Planned, not built': 'None', 'Situations checked': 'n/a', Usability: 'n/a' }
    expect(fillTemplate(TEMPLATE, kept).problems).toEqual([])
    const noUsability = fillTemplate(TEMPLATE, { 'Not exercised': 'Nothing', 'Planned, not built': 'None', 'Situations checked': 'n/a' })
    expect(noUsability.problems.join()).toMatch(/"Usability" is empty, and the template keeps it/)
    // The self-attack review (#1181): an author who skips it is sent to the situations, not let through
    const noSituations = fillTemplate(TEMPLATE, { 'Not exercised': 'Nothing', 'Planned, not built': 'None', Usability: 'n/a' })
    expect(noSituations.problems.join()).toMatch(/"Situations checked" is empty, and the template keeps it: .*Two builds on one store/)
    const dropped = fillTemplate(TEMPLATE, { ...kept, Why: 'Because.' })
    expect(dropped.warnings).toEqual(['"What changed" is left out.', '"Verified" is left out.', '"Closes" is left out.'])
    expect(dropped.body).toBe('## Why\n\nBecause.\n\n## Situations checked\n\nn/a\n\n## Usability\n\nn/a\n\n## Not exercised\n\nNothing\n\n## Planned, not built\n\nNone')
    expect(fillTemplate(TEMPLATE, { ...SECTIONS, Screenshots: 'x' }).problems).toEqual([
      'The template has no heading "Screenshots". Its headings: Why, What changed, Verified, Situations checked, Usability, Not exercised, Planned, not built, Closes.',
    ])
  })
})

// #2488: umbrella issues were closed by hand with planned items left, and about 40 such items had no owner
describe('the items an issue plans, and where each went', () => {
  it('reads task boxes anywhere, and numbered lines and rows of a table of work only under a heading of work', () => {
    const body = [
      '## Proposal',
      '',
      '1. **Close rule**: built in #2495.',
      '2. **Doc guard**: later,',
      '   once the rest is in.',
      '3. Templates: dropped: folded into 1.',
      '4. Read docs/plans/acp-adapter.md#13-the-pull-requests, plans/acp-adapter.md#13-the-pull-requests, plans/acp-adapter.md#13 and &#35;5 first.',
      '',
      '- [x] ticked',
      '- [ ] an open box',
      '- a plain bullet, no item',
      '',
      '## What happened',
      '',
      '1. The queue refused it',
      '',
      '## Steps to reproduce',
      '',
      '1. Open the app',
      '',
      '## Options (pick one)',
      '',
      '1. Read it as an id',
      '',
      '## Work units',
      '',
      '```',
      '1. in code',
      '```',
      '<!-- 5. in a comment -->',
      '| Unit | What | Issue |',
      '|---|---|---|',
      '| 1 | Factories | #2384 |',
      '| 4 | Layout | new |',
      '',
      '| Date | Time |',
      '|---|---|',
      '| 2026-11-01 | 120 ms |',
      '````',
      '```',
      '1. inside a four-tick fence',
      '````',
    ].join('\n')
    expect(planItems(body).map((i: { text: string; state: string | null }) => [i.text, i.state])).toEqual([
      ['1. **Close rule**: built in #2495.', 'carried'],
      ['2. **Doc guard**: later, once the rest is in.', null],
      ['3. Templates: dropped: folded into 1.', 'dropped'],
      ['4. Read docs/plans/acp-adapter.md#13-the-pull-requests, plans/acp-adapter.md#13-the-pull-requests, plans/acp-adapter.md#13 and &#35;5 first.', null],
      ['ticked', 'ticked'],
      ['an open box', null],
      ['| 1 | Factories | #2384 |', 'carried'],
      ['| 4 | Layout | new |', null],
    ])
    expect(planItems(body)[1].where).toBe('the body, "Proposal"')
    expect(planItems('## To do\n\n1. Built by https://github.com/ijun17/centralu/pull/7')[0].state).toBe('carried')
    // Facts, causes and observations are not work: without a heading of work no numbered line is an item
    expect(planItems('1. The cache is stale\n2. The read races the write')).toEqual([])
    // A bug's steps to reproduce are not work, but work on making something reproducible is
    expect(planItems('## Repro steps\n\n1. Open the app')).toEqual([])
    expect(planItems('## Fix: make the build reproducible\n\n1. Pin the clock')).toHaveLength(1)
  })

  it('reads the plan sections an issue cites, in the forms guard/doc-refs reads, and names the plans it cites with no section', () => {
    const body = 'Steps in docs/plans/acp-adapter.md §13, see [the plan](../docs/plans/assistant-rename.md#3-steps) and plans/mailbox.md "Words". A bare docs/plans/thin-shell.md is not read.'
    expect(citedPlans(body)).toEqual({
      sections: [
        { file: 'acp-adapter.md', section: '§13' },
        { file: 'assistant-rename.md', section: '#3-steps' },
        { file: 'mailbox.md', section: '"Words"' },
      ],
      bare: ['thin-shell.md'],
    })
    // A plan cited with a section somewhere is not bare where it is named again
    expect(citedPlans('docs/plans/acp-adapter.md §13, and later docs/plans/acp-adapter.md').bare).toEqual([])
    const plan = ['# Plan', '## 3. Steps', 'intro', '### 3.1 Detail', '1. one', '## 13. The pull requests', '1. **PR 1** (#2400)', '2. The rest', '## 14. Open questions', '1. A question'].join('\n')
    const pulls = '## 13. The pull requests\n1. **PR 1** (#2400)\n2. The rest'
    expect(planSection(plan, '§13')).toBe(pulls)
    expect(planSection(plan, '#13-the-pull-requests')).toBe(pulls)
    expect(planSection(plan, '"The pull requests"')).toBe(pulls)
    expect(planSection(plan, '§3')).toBe('## 3. Steps\nintro\n### 3.1 Detail\n1. one')
    expect(planSection(plan, '§3.1')).toBe('### 3.1 Detail\n1. one')
    expect(planSection(plan, '§1')).toBeNull()
    expect(planSection(plan, '§15')).toBeNull()
    // A number is compared whole: §1 is not the 1.2 before it
    expect(planSection('## 1.2 Detail\n1. a\n## 1. Why\n1. b', '§1')).toBe('## 1. Why\n1. b')
  })

  it("reads in a plan's section only its boxes and the numbered lines and rows under a heading of work, not its rules or facts", () => {
    const section = [
      '## 3. The shell',
      '1. Receive the content location.',
      '2. Spawn the keeper.',
      '- [ ] a box',
      '### 3.4 The pull requests',
      '1. PR 1 (#2400)',
      '2. The rest',
      '| Step | What |',
      '|---|---|',
      '| 5. Contract | not started |',
    ].join('\n')
    expect(planItems(section, 'docs/plans/thin-shell.md §3').map((i: { text: string; state: string | null }) => [i.text, i.state])).toEqual([
      ['a box', null],
      ['1. PR 1 (#2400)', 'carried'],
      ['2. The rest', null],
      ['| 5. Contract | not started |', null],
    ])
  })

  it('takes "None" for Planned, not built, or lines that each name an issue or say dropped, and nothing else', () => {
    const planned = (text: string) => fillTemplate(TEMPLATE, { 'Not exercised': 'Nothing', 'Situations checked': 'n/a', Usability: 'n/a', 'Planned, not built': text }).problems
    for (const ok of ['None', 'none.', 'None: all of it is built here.', 'Plan items left: none', 'Plan items left: #2490, #2491', "- The doc guard: #2490\n- The brief: dropped: Centralu's, not this repository's"]) expect(planned(ok), ok).toEqual([])
    expect(planned('')).toEqual(['"Planned, not built" is empty. Name each planned item this change does not build with the issue that carries it (#N), or "dropped: <why>"; or "None" when it builds all of it.'])
    expect(planned('- #2490\n- the rest, later\n- n/a')).toEqual(['"Planned, not built" has lines naming no issue (#N) and not saying "dropped: <why>": "- the rest, later", "- n/a".'])
  })
})

// --- The app, against a fake gh ---------------------------------------------------------------------

/** How the fake gh answers (fake-gh.test-helpers.ts gives it args, stdin, st and save, and logs each call) */
const FAKE_GH = String.raw`
const fail = (stderr, code = 1, stdout = '') => { process.stdout.write(stdout); process.stderr.write(stderr); process.exit(code) }
const json = (v) => { process.stdout.write(JSON.stringify(v)); process.exit(0) }
if (st.mode === 'offline') fail('error connecting to api.github.com\n')
const REPO = 'ijun17/centralu'
if (args[0] === 'pr' && args[1] === 'view') {
  const pr = st.prs[args[2]]
  if (!pr) fail('GraphQL: Could not resolve to a PullRequest with the number of ' + args[2] + '.\n')
  json(pr)
}
if (args[0] === 'issue' && args[1] === 'view') {
  const issue = (st.issues ?? {})[args[2]]
  if (!issue) fail('GraphQL: Could not resolve to an issue or pull request with the number of ' + args[2] + '. (repository.issue)\n')
  json({ title: 'An issue', body: '', state: 'OPEN', url: 'https://github.com/' + REPO + '/issues/' + args[2], ...issue })
}
if (args[0] === 'pr' && args[1] === 'list') {
  if (args.includes('--base')) json(Object.values(st.prs).filter((p) => p.baseRefName === args[args.indexOf('--base') + 1] && p.state === 'OPEN'))
  const head = args[args.indexOf('--head') + 1]
  json(Object.values(st.prs).filter((p) => p.headRefName === head))
}
if (args[0] === 'pr' && args[1] === 'ready') {
  const p = st.prs[args[2]]
  if (!p) fail('GraphQL: Could not resolve to a PullRequest with the number of ' + args[2] + '.\n')
  p.isDraft = args.includes('--undo')
  save()
  process.exit(0)
}
if (args[0] === 'api' && args[1] === '-X') {
  const [method, path] = [args[2], args[3]]
  const body = JSON.parse(stdin)
  if (method === 'POST' && path === 'repos/' + REPO + '/pulls') {
    if (st.prExists) fail('gh: Validation Failed (HTTP 422)\n', 1, JSON.stringify({ message: 'Validation Failed', errors: [{ message: 'A pull request already exists for ijun17:' + body.head + '.' }] }))
    json({ number: 900, html_url: 'https://github.com/' + REPO + '/pull/900', head: { sha: 'e'.repeat(40) } })
  }
  if (method === 'POST' && path === 'repos/' + REPO + '/issues') json({ number: 901, html_url: 'https://github.com/' + REPO + '/issues/901' })
  const comment = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(path)
  if (method === 'POST' && comment) json({ id: 1, node_id: 'IC_1', html_url: 'https://github.com/' + REPO + '/issues/' + comment[1] + '#issuecomment-1', body: body.body, created_at: '2026-10-12T10:00:00Z', user: { login: 'owner' } })
  const labels = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)\/labels$/.exec(path)
  if (method === 'POST' && labels) {
    if (st.labelsRefused) fail('gh: Resource not accessible by integration (HTTP 403)\n', 1, '{"message":"Resource not accessible by integration"}')
    json(body.labels.map((name) => ({ name })))
  }
  const status = /^repos\/[^/]+\/[^/]+\/statuses\/(\w+)$/.exec(path)
  if (method === 'POST' && status) {
    if (st.statusRefused) fail('gh: Resource not accessible by integration (HTTP 403)\n', 1, '{"message":"Resource not accessible by integration"}')
    st.statuses = { ...st.statuses, [status[1]]: [{ state: body.state, context: body.context, description: body.description }, ...((st.statuses ?? {})[status[1]] ?? [])] }
    save()
    json({ id: 1, state: body.state })
  }
  const closing = /^repos\/[^/]+\/[^/]+\/issues\/(\d+)$/.exec(path)
  if (method === 'PATCH' && closing) {
    st.issues[closing[1]].state = 'CLOSED'
    save()
    json({ number: Number(closing[1]), state: body.state })
  }
  const pull = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(path)
  if (method === 'PATCH' && pull) {
    st.prs[pull[1]].baseRefName = body.base
    save()
    json({ number: Number(pull[1]) })
  }
}
if (args[0] === 'api' && args[1] === '-H') {
  const m = /^repos\/[^/]+\/[^/]+\/contents\/([^?]+)(?:\?ref=(.*))?$/.exec(args[3])
  const text = m && st.files[decodeURIComponent(m[1])]
  if (text === undefined || text === null) fail('gh: Not Found (HTTP 404)\n', 1, '{"message":"Not Found"}')
  process.stdout.write(text)
  process.exit(0)
}
if (args[0] === 'api' && /\/commits\/\w+\/status\?/.test(args[1])) json({ statuses: (st.statuses ?? {})[args[1].split('/')[4]] ?? [] })
if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+$/.test(args[1])) json({ default_branch: 'main', permissions: { admin: true, maintain: true, push: true } })
fail('fake gh: unexpected call ' + JSON.stringify(args) + '\n')
`

const ref: AppRef = { projectId: 'p1', appId: 'project-board' }
const agent: AppCaller = { kind: 'session', sessionId: 's1' }
let root = ''
/** Where git is, when the PATH has to be told (gitWrapper) */
let gitDirs: string[] = []
let rt: ExternalApps | null = null
let gh: FakeGh

type Pr = { number: number; state: string; headRefName: string; baseRefName: string; headRefOid: string; mergeCommit: { oid: string } | null; isCrossRepository: boolean; title: string; body: string; isDraft: boolean; mergeable: string; url: string; labels?: { name: string }[]; closingIssuesReferences?: { number: number; repository: { name: string; owner: { login: string } } }[] }
type Status = { state: string; context: string; description: string }
type Issue = { title?: string; body?: string; state?: string; url?: string }
type State = { mode: string; files: Record<string, string | null>; prs: Record<string, Pr>; issues?: Record<string, Issue>; prExists?: boolean; labelsRefused?: boolean; statusRefused?: boolean; statuses?: Record<string, Status[]> }

const pr = (number: number, extra: Partial<Pr>): Pr => ({
  number,
  state: 'OPEN',
  headRefName: `b${number}`,
  baseRefName: 'main',
  headRefOid: '0'.repeat(40),
  mergeCommit: null,
  isCrossRepository: false,
  title: `PR ${number}`,
  body: '',
  isDraft: false,
  mergeable: 'MERGEABLE',
  url: `https://github.com/ijun17/centralu/pull/${number}`,
  ...extra,
})

/**
 * git as the app finds it on its PATH: the real binary, called through a wrapper, so the folder git
 * lives in (Homebrew's often holds the real gh too) is never on the app's PATH.
 */

beforeEach(() => {
  // The long form of the folder, which is what git answers: a runner's temp folder is named with 8.3 (RUNNER~1)
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-project-board-contribute-')))
  mkdirSync(join(root, 'data'))
  gh = fakeGh(root, FAKE_GH, { inProcess: true })
  gitDirs = gitWrapper(gh.bin)
  const state: State = {
    mode: 'ok',
    files: { '.github/PULL_REQUEST_TEMPLATE.md': TEMPLATE, 'docs/commit-conventions.md': CONVENTIONS_DOC },
    prs: {},
  }
  gh.setState(state)
})

// Waiting for the app trees can take a while on a loaded Windows machine: grace, kill, the process listing and
// a taskkill per leftover, past the default 10 s hook limit (#1312)
afterEach(async () => {
  // Until the app and what it left running have ended: they run Node from this folder and write in it
  await rt?.dispose({ awaitTree: true })
  rt = null
  await removeFakeDir(root)
}, 30_000 * SLOW)

// A gh that the app was starting when the test ended its tree stays suspended on Windows, for ever (fake-gh.test-helpers.ts)
afterAll(() => {
  endLeftoverFakes()
}, 60_000 * SLOW)

function runtime() {
  rt = new ExternalApps({
    projects: () => [{ id: 'p1', path: REPO_ROOT, trusted: true }],
    dataRoot: join(root, 'data'),
    reservedIds: [],
    env: gh.env({ GIT_CONFIG_NOSYSTEM: '1' }, gitDirs),
    timing: { idleMs: 60_000, graceMs: 1_000, backoffBaseMs: 20, probeTimeoutMs: 5_000, connectTimeoutMs: 10_000 },
  })
  rt.refresh()
  return rt
}

async function call(name: string, args: Record<string, unknown> = {}, caller: AppCaller = agent) {
  const out = await rt!.call(ref, name, args, caller)
  if (!out.result) throw new Error(`${name} did not answer: ${out.status} ${out.error}`)
  return { text: resultText(out.result), isError: out.result.isError === true, data: out.result.structuredContent as any }
}
const ghCalls = () => gh.calls()
const writes = () => ghCalls().filter((c) => c.args[0] === 'api' && c.args[1] === '-X')
const patchState = (fn: (s: State) => void) => gh.patchState<State>(fn)
function filesNamed(dir: string, name: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesNamed(join(dir, e.name), name) : e.name === name ? [join(dir, e.name)] : []))
}

describe('the board app carries the contribution procedure', { timeout: 60_000 * SLOW }, () => {
  it('passes check, with the new tools annotated and open to agents', async () => {
    const r = await runtime().check(ref)
    expect(r.text.split('\n').filter((l) => l.startsWith('- problem'))).toEqual([])
    for (const line of [
      'comment — changes, model',
      'save_answer — changes, app',
      'file_issue — changes, model',
      'close_issue — changes, model',
      'open_pr — changes, model',
      'commit_check — reads, model',
      'rebase_stack — changes, model',
      'private_words — reads, model+app',
      'edit_private_words — changes, model+app',
    ])
      expect(r.text).toContain(line)
  })

  it('keeps the private word list in the data folder, never in the repository, and edits it', async () => {
    runtime()
    expect((await call('private_words')).data).toMatchObject({ count: 0, words: [] })
    const added = await call('edit_private_words', { add: ['Moonbase', ' side quest ', 'moonbase'] })
    expect(added.data.summary).toBe('Added "Moonbase", "side quest". 2 private words.')
    expect(added.data.words).toEqual(['Moonbase', 'side quest'])
    const removed = await call('edit_private_words', { remove: ['MOONBASE'] })
    expect(removed.data.summary).toBe('Removed "Moonbase". 1 private word.')
    const [file] = filesNamed(join(root, 'data'), 'private-words.json')
    expect(JSON.parse(readFileSync(file!, 'utf8'))).toEqual({ words: ['side quest'] })
    expect(existsSync(join(REPO_ROOT, '.centralu/apps/project-board/private-words.json'))).toBe(false)
    expect(filesNamed(join(REPO_ROOT, '.centralu/apps/project-board'), 'private-words.json')).toEqual([])
  })

  /*
   * The screen's dialog and an agent may edit the list at the same moment. Each edit reads the list,
   * then writes it whole: two at once must not both start from the list before either, or the later
   * write drops the earlier one's word. They run one at a time, like every other write.
   */
  it('keeps both words when two edits of the private list arrive at once', async () => {
    runtime()
    const words = ['Moonbase', 'Side quest', 'Lantern', 'Harbor']
    await Promise.all(words.map((w) => call('edit_private_words', { add: [w] })))
    expect([...(await call('private_words')).data.words].sort()).toEqual([...words].sort())
  })

  /*
   * The owner answers decisions in Korean on the screen, and that text is saved on this computer, not
   * posted (tooling/project-board-reader.test.ts). What reaches GitHub is an agent's comment, held to
   * English, the private list and no attribution.
   */
  const KOREAN = '**Decision (owner, 2026-10-12):** A로 갑니다. #406에 합칩니다.'

  it("refuses an agent's comment that is not in English, and lets it quote the exact words in code", async () => {
    runtime()
    const agentTry = await call('comment', { item: 113, body: KOREAN })
    expect(agentTry.isError).toBe(true)
    expect(agentTry.text).toBe(
      'Not posted on #113: The comment is not in English ("로 갑니다"). Write it in English; a word whose exact form matters goes in backticks or a > quote (CONTRIBUTING.md, Language).',
    )
    expect(writes()).toEqual([])
    expect((await call('comment', { item: 113, body: 'The owner chose A: `A로 갑니다`.' })).isError).toBe(false)
    expect(writes()).toHaveLength(1)
  })

  it.each([
    ['a private word', 'Tested on the Moonbase build.', /private list: "Moonbase"/],
    ['an attribution line', 'Done.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)', /attribution lines/],
  ])("refuses %s in an agent's comment", async (_, agentText, why) => {
    runtime()
    await call('edit_private_words', { add: ['Moonbase'] })
    const agentTry = await call('comment', { item: 113, body: agentText })
    expect(agentTry.isError).toBe(true)
    expect(agentTry.text).toMatch(why)
    expect(writes()).toEqual([])
  })

  it('files an issue after the same checks, or checks only with dryRun', async () => {
    runtime()
    await call('edit_private_words', { add: ['Moonbase'] })
    const refused = await call('file_issue', { title: 'Crash in the Moonbase build', body: 'Steps.' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toBe(
      ['Not filed: One rule fails; nothing was sent to GitHub.', 'The title contains a word from the private list: "Moonbase". Leave it out or say it in general terms.'].join('\n'),
    )
    expect((await call('file_issue', { title: 'A crash on start', body: 'Steps.', dryRun: true })).text).toBe('Ready to file "A crash on start" on ijun17/centralu (dry run, nothing sent).')
    expect(writes()).toEqual([])
    const filed = await call('file_issue', { title: 'A crash on start', body: 'Steps.', labels: ['bug'] })
    expect(filed.text).toBe('Filed #901 "A crash on start": https://github.com/ijun17/centralu/issues/901')
    expect(writes()).toEqual([{ args: ['api', '-X', 'POST', 'repos/ijun17/centralu/issues', '--input', '-'], stdin: JSON.stringify({ title: 'A crash on start', body: 'Steps.', labels: ['bug'] }) }])
  })

  const PR = {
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
    // pnpm pre-pr has its own tests below, on a checkout made for them
    skipPrePr: 'The template is what these tests are about.',
  }

  it("opens a pull request with the repository's template filled from its base branch", async () => {
    runtime()
    const r = await call('open_pr', PR)
    expect(r.isError).toBe(false)
    expect(r.text).toBe('Opened #900 "feat(apps): add contribution tools to the board" from feat/tools into main: https://github.com/ijun17/centralu/pull/900 Labelled tier:deep.')
    const [post] = writes()
    expect(post!.args).toEqual(['api', '-X', 'POST', 'repos/ijun17/centralu/pulls', '--input', '-'])
    expect(JSON.parse(post!.stdin!)).toEqual({
      title: PR.title,
      head: 'feat/tools',
      base: 'main',
      draft: false,
      body: '## Why\n\nProcedure errors.\n\n## What changed\n\nTools.\n\n## Verified\n\nTests.\n\n`pnpm pre-pr` was not run: The template is what these tests are about.\nTier: deep (pnpm pre-pr was not run, so the paths were not judged).\n\n## Situations checked\n\nTwo at once: each call opens its own.\n\n## Usability\n\nn/a\n\n## Not exercised\n\nThe packaged app.\n\n## Planned, not built\n\nNone\n\n## Closes\n\nNone: Refs #386',
    })
    // The template was read from the base branch, the place a pull request cannot change for itself
    expect(ghCalls().find((c) => c.args.some((a) => a.includes('/contents/')))!.args[3]).toBe('repos/ijun17/centralu/contents/.github/PULL_REQUEST_TEMPLATE.md?ref=main')
  })

  // #2449: #2448 gave "2447" for closes, GitHub linked nothing, and the issue stayed open after the merge
  it('writes a keyword for each issue closes names, says what GitHub will close, and refuses what it cannot write', async () => {
    const linked = { number: 2447, repository: { name: 'centralu', owner: { login: 'ijun17' } } }
    patchState((s) => (s.prs['900'] = pr(900, { closingIssuesReferences: [linked] })))
    runtime()
    const r = await call('open_pr', { ...PR, closes: [2447, '#2448', 2447] })
    expect(r.isError, r.text).toBe(false)
    expect(JSON.parse(writes()[0]!.stdin!).body).toMatch(/## Closes\n\nCloses #2447\nCloses #2448$/)
    expect(r.text).toContain('pull/900 Closes #2447 on merge. Labelled tier:deep.')
    expect(r.text).toContain('GitHub links only #2447 to close on merge, not #2448: check that each is an open issue it can see.')
    const sent = writes().length
    for (const [closes, said] of [
      [undefined, 'closes is missing'],
      ['Refs #2386 (no issue of its own)', `closes takes issues, and "Refs #2386 (no issue of its own)" is not one: give 8, "#8", "owner/repo#8" or an issue's URL, or { none: "<why>" } when it closes no issue.`],
      [[], 'closes names no issue'],
      [{ none: '  ' }, 'closes.none needs the reason it closes no issue'],
      [{ none: 'a sweep; Closes #2449 later' }, 'closes.none says it closes #2449, and GitHub would close it on merge'],
      [[5, 'https://github.com/ijun17/centralu/pull/2448'], 'closes takes issues, and "https://github.com/ijun17/centralu/pull/2448" is not one: give 8'],
    ] as const) {
      const refused = await call('open_pr', { ...PR, closes, dryRun: true })
      expect(refused.isError, JSON.stringify(closes)).toBe(true)
      expect(refused.text).toContain(said)
    }
    // One issue alone is a list of one; an issue of another repository is written with its name
    const closed = async (closes: unknown) => ((await call('open_pr', { ...PR, closes, dryRun: true })).data.body as string).split('## Closes\n\n')[1]
    expect(await closed('2447')).toBe('Closes #2447')
    expect(await closed(['someone/else#5', 6, 'https://github.com/ijun17/centralu/issues/6'])).toBe('Closes someone/else#5\nCloses #6')
    // A bare number is the pull request's own repository's issue, as GitHub reads it there
    const other = await call('open_pr', { ...PR, repo: 'someone/else', closes: [5, 'ijun17/centralu#6'], dryRun: true })
    expect((other.data.body as string).split('## Closes\n\n')[1]).toBe('Closes #5\nCloses ijun17/centralu#6')
    const hand = await call('open_pr', { ...PR, sections: { Closes: 'Closes #1' }, dryRun: true })
    expect(hand.text).toContain('Give what it closes as closes, not as sections.Closes')
    expect(writes()).toHaveLength(sent)
  })

  // Another repository's template may have no Closes heading: nothing is asked for, and a closes given is refused as any heading it lacks
  it('asks for no closes when the template has no Closes heading', async () => {
    patchState((s) => (s.files['.github/PULL_REQUEST_TEMPLATE.md'] = TEMPLATE.split('## Closes')[0]!))
    runtime()
    const { closes: _, ...withoutCloses } = PR
    const dry = await call('open_pr', { ...withoutCloses, dryRun: true })
    expect(dry.isError, dry.text).toBe(false)
    expect(dry.data.body).not.toContain('Closes')
    expect((await call('open_pr', { ...PR, dryRun: true })).text).toContain('The template has no heading "Closes".')
  })

  // A stack on a branch cut before the template had "Planned, not built" fills that branch's template: the field is left out there
  it('leaves plannedNotBuilt out, rather than refusing it, against a template without the heading', async () => {
    patchState((s) => (s.files['.github/PULL_REQUEST_TEMPLATE.md'] = TEMPLATE.replace(/## Planned, not built[\s\S]*?(?=## Closes)/, '')))
    runtime()
    const dry = await call('open_pr', { ...PR, dryRun: true })
    expect(dry.isError, dry.text).toBe(false)
    expect(dry.data.body).not.toContain('Planned, not built')
  })

  // #2488: #59 and #2133 were closed by hand with planned items left, which then had no owner
  const UMBRELLA = '## Proposal\n\n1. Close rule (#2495)\n2. Doc guard, later\n3. Templates\n\nIts steps: docs/plans/acp-adapter.md §2'
  const PLAN = '# X\n\n## 1. Why\n\n1. not cited, not read\n\n## 2. Steps\n\n- [x] step one\n- [ ] step two\n'

  it('closes an issue only once every item it and its cited plan section plan went somewhere, and records where each went', async () => {
    patchState((s) => {
      s.issues = { '2488': { body: UMBRELLA } }
      s.files['docs/plans/acp-adapter.md'] = PLAN
    })
    runtime()
    const refused = await call('close_issue', { item: 2488, comment: 'Items 1 and 3 landed in #2495.' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toBe(
      [
        'Not closed: one rule fails; nothing was sent to GitHub.',
        '#2488 plans 3 items not built, carried or dropped. For each, in #2488: tick it, name the issue or pull request that carries it (#N), or add "dropped: <why>" to it; or give items: { "<n>": "#N" or "dropped: <why>" }, which the closing comment records.',
        'Items left:',
        'item 2: "2. Doc guard, later" (the body, "Proposal")',
        'item 3: "3. Templates" (the body, "Proposal")',
        'item 5: "step two" (docs/plans/acp-adapter.md §2, "2. Steps")',
      ].join('\n'),
    )
    // The plan as it is on the default branch
    expect(ghCalls().some((c) => c.args.includes('repos/ijun17/centralu/contents/docs/plans/acp-adapter.md?ref=main'))).toBe(true)
    const wrong = await call('close_issue', { item: 2488, comment: 'Done.', items: { 2: 'later', 9: '#1', 3: '#2495', 5: 'dropped: one covers it' } })
    expect(wrong.data.problems).toEqual([
      'items.2 ("later") names no issue or pull request (#N) and does not say "dropped: <why>".',
      'items names "9", and #2488 has items 1 to 5.',
      '#2488 plans 1 item not built, carried or dropped. For each, in #2488: tick it, name the issue or pull request that carries it (#N), or add "dropped: <why>" to it; or give items: { "<n>": "#N" or "dropped: <why>" }, which the closing comment records.',
    ])
    expect(writes()).toEqual([])
    const closed = await call('close_issue', { item: 2488, comment: 'Items 1 and 3 landed in #2495.', items: { 2: '#2490', 3: '#2495', 5: 'dropped: one covers it' } })
    expect(closed.isError, closed.text).toBe(false)
    expect(closed.text).toBe('Closed #2488 as completed, with where each of its 5 planned items went: https://github.com/ijun17/centralu/issues/2488#issuecomment-1')
    expect(writes().map((w) => [w.args[3], JSON.parse(w.stdin!)])).toEqual([
      [
        'repos/ijun17/centralu/issues/2488/comments',
        {
          body: 'Items 1 and 3 landed in #2495.\n\nPlanned items (5):\n- Item 1, "1. Close rule (#2495)": as the item says\n- Item 2, "2. Doc guard, later": #2490\n- Item 3, "3. Templates": #2495\n- Item 4, "step one": done (ticked)\n- Item 5, "step two": dropped: one covers it',
        },
      ],
      ['repos/ijun17/centralu/issues/2488', { state: 'closed', state_reason: 'completed' }],
    ])
    expect((await call('close_issue', { item: 2488, comment: 'Again.' })).text).toBe('Not closed: #2488 is closed already; nothing was sent to GitHub.')
    // A citation that does not read would close the plan unchecked; an item's number is written as the refusal writes it
    patchState((s) => (s.issues!['2489'] = { body: '- [ ] a box\n\nIts steps: docs/plans/acp-adapter.md §13' }))
    const unread = await call('close_issue', { item: 2489, comment: 'Done.', items: { '01': '#5' } })
    expect(unread.data.problems).toEqual([
      'docs/plans/acp-adapter.md §13, which the issue cites, is not on main (no heading of that section): correct the citation in #2489, or take it out if the plan is not its plan.',
      'items names "01", and #2489 has items 1 to 1.',
      '#2489 plans 1 item not built, carried or dropped. For each, in #2489: tick it, name the issue or pull request that carries it (#N), or add "dropped: <why>" to it; or give items: { "<n>": "#N" or "dropped: <why>" }, which the closing comment records.',
    ])
    expect(writes()).toHaveLength(2)
  })

  it('asks a reason for each item left when closing as not planned too, warns of a plan named without a section, and refuses a pull request, an issue nobody can see and a comment not in English', async () => {
    patchState((s) => (s.issues = { '7': { body: '- [ ] a box' }, '8': { url: 'https://github.com/ijun17/centralu/pull/8' }, '9': { body: 'No plan here; the background is docs/plans/thin-shell.md.' } }))
    runtime()
    // Switching the reason does not get past the rule: the item is dropped with its own reason
    const switched = await call('close_issue', { item: 7, comment: 'Superseded by #10.', reason: 'not planned' })
    expect(switched.isError).toBe(true)
    expect(switched.data.open).toEqual([{ n: 1, text: 'a box', where: 'the body' }])
    const notPlanned = await call('close_issue', { item: 7, comment: 'Superseded by #10.', reason: 'not planned', items: { 1: 'dropped: #10 does it another way' } })
    expect(notPlanned.isError, notPlanned.text).toBe(false)
    expect(writes().map((w) => JSON.parse(w.stdin!))).toEqual([{ body: 'Superseded by #10.\n\nPlanned items (1):\n- Item 1, "a box": dropped: #10 does it another way' }, { state: 'closed', state_reason: 'not_planned' }])
    expect((await call('close_issue', { item: 8, comment: 'Done.' })).text).toBe('Not closed: #8 is a pull request; close_issue closes issues (a pull request closes when it lands, or with gh pr close).')
    expect((await call('close_issue', { item: 404, comment: 'Done.' })).text).toMatch(/^Not closed: ijun17\/centralu#404 is not an issue or pull request this GitHub login can see/)
    expect((await call('close_issue', { item: 9, comment: '끝났습니다.' })).data.problems.join()).toMatch(/not in English/)
    expect(writes()).toHaveLength(2)
    // An issue that plans nothing closes with the comment alone; a plan it names with no section is not read, and it says so
    expect((await call('close_issue', { item: 9, comment: 'Done in #11.' })).text).toBe(
      [
        'Closed #9 as completed: https://github.com/ijun17/centralu/issues/9#issuecomment-1',
        'Warnings:',
        'docs/plans/thin-shell.md, which the issue names without a section, was not read: cite the section that lists its work (thin-shell.md §n) to have it checked.',
      ].join('\n'),
    )
    expect(JSON.parse(writes()[2]!.stdin!)).toEqual({ body: 'Done in #11.' })
  })

  // #1066: a stack's lower pull requests are drafts, and build.yml runs no CI for a draft
  it('turns the pull request a new one is stacked on into a draft, and leaves one on main alone', async () => {
    patchState((s) => {
      s.prs['5'] = pr(5, { headRefName: 'feat/low' })
      s.prs['6'] = pr(6, { headRefName: 'feat/lower-draft', isDraft: true })
    })
    runtime()
    const dry = await call('open_pr', { ...PR, base: 'feat/low', dryRun: true })
    expect(dry.text).toContain("Would turn #5, which this one is stacked on, into a draft: a stack's lower pull requests run no CI")
    expect(ghCalls().filter((c) => c.args[1] === 'ready')).toEqual([])
    const r = await call('open_pr', { ...PR, base: 'feat/low' })
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toContain("Turned #5, which this one is stacked on, into a draft: a stack's lower pull requests run no CI")
    expect(r.data.drafted).toBe(5)
    expect(ghCalls().filter((c) => c.args[1] === 'ready').map((c) => c.args)).toEqual([['pr', 'ready', '5', '--undo', '-R', 'ijun17/centralu']])
    // The new one is the top: not a draft
    expect(JSON.parse(writes()[0]!.stdin!).draft).toBe(false)
    // Already a draft, or opened on main: nothing to turn
    for (const base of ['feat/lower-draft', 'main']) {
      const again = await call('open_pr', { ...PR, base })
      expect(again.text).not.toContain('into a draft')
    }
    expect(ghCalls().filter((c) => c.args[1] === 'ready')).toHaveLength(1)
  })

  // #1673: the merge queue lands a queued pull request as itself, and never merges a draft it did not make: drafting it as a
  // lower would stall it. It stays ready, and the answer says the new one needs a restack once it lands
  it('leaves the pull request it is stacked on ready when the merge queue holds it', async () => {
    patchState((s) => {
      s.prs['5'] = pr(5, { headRefName: 'feat/low' })
    })
    const dir = join(root, 'data', 'app-data', 'p1', 'project-board')
    mkdirSync(dir, { recursive: true })
    const queued = { repo: 'ijun17/centralu', pr: 5, lowers: [], owner: 'lander', state: 'ci', queuedAt: new Date().toISOString(), reruns: {} }
    writeFileSync(join(dir, 'merge-queue.json'), JSON.stringify({ version: 1, seq: 0, pause: null, items: [queued], events: [], batches: [], batchSeq: 0, batchOff: null }))
    runtime()
    const dry = await call('open_pr', { ...PR, base: 'feat/low', dryRun: true })
    expect(dry.text).not.toContain('into a draft')
    const r = await call('open_pr', { ...PR, base: 'feat/low' })
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toContain('#5, which this one is stacked on, is in the merge queue, so it stays ready')
    expect(r.text).toContain('rebase_stack')
    expect(r.data.drafted).toBeUndefined()
    expect(ghCalls().filter((c) => c.args[1] === 'ready')).toEqual([])
  })

  // #2098: a lower of a queued stack is held by the queue as much as a queued top is: drafting it stalled the stack
  it('leaves the pull request it is stacked on ready when it is a lower under a stack the merge queue holds', async () => {
    patchState((s) => {
      s.prs['5'] = pr(5, { headRefName: 'feat/low' })
    })
    const dir = join(root, 'data', 'app-data', 'p1', 'project-board')
    mkdirSync(dir, { recursive: true })
    const queued = { repo: 'ijun17/centralu', pr: 9, lowers: [5], owner: 'lander', state: 'ci', queuedAt: new Date().toISOString(), reruns: {} }
    writeFileSync(join(dir, 'merge-queue.json'), JSON.stringify({ version: 1, seq: 0, pause: null, items: [queued], events: [], batches: [], batchSeq: 0, batchOff: null }))
    runtime()
    const r = await call('open_pr', { ...PR, base: 'feat/low' })
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toContain('#5, which this one is stacked on, is in the merge queue, so it stays ready')
    expect(r.data.drafted).toBeUndefined()
    expect(ghCalls().filter((c) => c.args[1] === 'ready')).toEqual([])
    // Landed or closed, the queue holds it no more: it is drafted as any lower
    writeFileSync(join(dir, 'merge-queue.json'), JSON.stringify({ version: 1, seq: 0, pause: null, items: [{ ...queued, state: 'merged' }], events: [], batches: [], batchSeq: 0, batchOff: null }))
    const again = await call('open_pr', { ...PR, base: 'feat/low' })
    expect(again.data.drafted).toBe(5)
  })

  // #2098: queue_merge refused #2090 and #2092 for this much later, and each had to be renamed by hand
  it('refuses a title whose squash subject would be over 72 characters, in the words queue_merge uses, and opens nothing', async () => {
    runtime()
    const fits = `feat(apps): ${'x'.repeat(52)}` // 64 + " (#9999)" = 72
    const long = `feat(apps): ${'x'.repeat(53)}`
    const refused = await call('open_pr', { ...PR, title: long })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain(`the squash subject "${long} (#9999)" is 73 characters, over 72. Shorten the title.`)
    expect(writes()).toEqual([])
    const ok = await call('open_pr', { ...PR, title: fits })
    expect(ok.isError, ok.text).toBe(false)
  })

  it('refuses a pull request with an empty Not exercised, a bad title or a heading the template lacks, sending nothing', async () => {
    runtime()
    const empty = await call('open_pr', { ...PR, notExercised: '  ' })
    expect(empty.isError).toBe(true)
    expect(empty.data.problems.join()).toMatch(/"Not exercised" is empty/)
    const na = await call('open_pr', { ...PR, notExercised: 'N/A' })
    expect(na.data.problems.join()).toMatch(/"Not exercised" is only "N\/A"/)
    const title = await call('open_pr', { ...PR, title: 'Add contribution tools' })
    expect(title.data.problems.join()).toMatch(/^Title: The subject "Add contribution tools" is not <type>/)
    const extra = await call('open_pr', { ...PR, sections: { Screenshots: 'x' } })
    expect(extra.data.problems.join()).toMatch(/no heading "Screenshots"/)
    const attribution = await call('open_pr', { ...PR, verified: 'Tests.\n\nCo-Authored-By: Claude <noreply@anthropic.com>' })
    expect(attribution.data.problems.join()).toMatch(/The description carries attribution lines/)
    expect(writes()).toEqual([])
    // dryRun answers the description it would send, and sends nothing
    const dry = await call('open_pr', { ...PR, dryRun: true })
    expect(dry.data.body).toContain('## Not exercised\n\nThe packaged app.')
    expect(writes()).toEqual([])
  })

  it('finds the template where GitHub looks for it, and says what GitHub refused', async () => {
    runtime()
    patchState((s) => {
      s.files['.github/PULL_REQUEST_TEMPLATE.md'] = null
      s.files['docs/PULL_REQUEST_TEMPLATE.md'] = TEMPLATE
      s.prExists = true
    })
    const r = await call('open_pr', PR)
    expect(r.isError).toBe(true)
    expect(r.text).toBe('Not opened: GitHub refused the pull request: Validation Failed (HTTP 422) (A pull request already exists for ijun17:feat/tools.)')
    patchState((s) => (s.files['docs/PULL_REQUEST_TEMPLATE.md'] = null))
    const none = await call('open_pr', { ...PR, base: 'release' })
    expect(none.text).toMatch(/^Not opened: ijun17\/centralu has no pull request template on release to fill/)
  })

  it("checks commit messages against the repository's conventions, read from its default branch", async () => {
    runtime()
    const good = await call('commit_check', { message: 'fix(ui): keep focus\n\nThe caret went missing.' })
    expect(good.isError).toBe(false)
    expect(good.text).toBe('The message follows docs/commit-conventions.md.\n"fix(ui): keep focus": ok')
    expect(good.data.summary).toBe('The message follows docs/commit-conventions.md.')
    const bad = await call('commit_check', { messages: ['Fix focus', 'fix(ui): keep focus\n\nCo-Authored-By: Claude <noreply@anthropic.com>', 'fix(ui): added focus'] })
    expect(bad.isError).toBe(true)
    expect(bad.data.results).toEqual([
      '1. "Fix focus": refused',
      '  The subject "Fix focus" is not <type>(<scope>): <description>, for example "fix(ui): keep grid focus on the orchestrator".',
      '2. "fix(ui): keep focus": refused',
      '  The message carries attribution lines ("Co-Authored-By: Claude <noreply@anthropic.com>"). Remove them: nothing here is signed by a tool (docs/commit-conventions.md).',
      '3. "fix(ui): added focus": ok',
      '  (warning) "added" reads as a report; the description is imperative ("add", not "added" or "adds").',
    ])
    // A repository without the document is checked against the usual types, and the answer says so
    patchState((s) => (s.files['docs/commit-conventions.md'] = null))
    const elsewhere = await call('commit_check', { message: 'feat: add a thing', repo: 'someone/else' })
    expect(elsewhere.text).toBe('The message follows the usual Conventional Commits rules (someone/else has no docs/commit-conventions.md).\n"feat: add a thing": ok')
  })
})

// --- rebase_stack, on real repositories ------------------------------------------------------------

const commit = (cwd: string, file: string, text: string, message: string) => {
  writeFileSync(join(cwd, file), text)
  g(cwd, 'add', file)
  g(cwd, 'commit', '-q', '-m', message)
  return g(cwd, 'rev-parse', 'HEAD')
}

type Stack = { work: string; origin: string; c0: string; l1: string; l2: string; u1: string; u2: string; squash: string; mainTip: string }

/**
 * A stack as GitHub leaves it after the lower pull request (#1, branch `low`) was squash-merged:
 * `up` (#2) has `low`'s commits under its own, and main has one squash commit with `low`'s change.
 * `origin.git` stands for GitHub; the checkout's remote is GitHub's address, which git rewrites to it,
 * so the app's check that the remote is ijun17/centralu sees what it sees on a real checkout.
 *
 * - `mainMoves`: main gained a commit before the merge: on another file, on `up`'s own file, or two
 *   lines above a line `up` changes (`near`: replays cleanly, but every diff's context differs)
 * - `stale`: `up` was cut from `low`'s first commit, and `low` got its second one after
 */
function stack({ mainMoves = 'none', stale = false }: { mainMoves?: 'none' | 'other' | 'conflict' | 'near'; stale?: boolean } = {}): Stack {
  const { origin, work } = githubStandIn(root)
  const lines = (changed: Record<number, string> = {}) => Array.from({ length: 10 }, (_, i) => changed[i + 1] ?? `line ${i + 1}`).join('\n') + '\n'
  writeFileSync(join(work, 'e.txt'), lines())
  g(work, 'add', 'e.txt')
  const c0 = commit(work, 'a.txt', 'a\n', 'base')
  g(work, 'checkout', '-q', '-b', 'low')
  const l1 = commit(work, 'b.txt', '1\n', 'low 1')
  let l2 = ''
  if (!stale) l2 = commit(work, 'b.txt', '1\n2\n', 'low 2')
  g(work, 'checkout', '-q', '-b', 'up')
  const u1 = commit(work, 'c.txt', 'u\n', 'up 1')
  if (mainMoves === 'near') writeFileSync(join(work, 'e.txt'), lines({ 4: 'up changed line 4' }))
  g(work, 'add', 'e.txt')
  const u2 = commit(work, 'c.txt', 'u\nu2\n', 'up 2')
  if (stale) {
    g(work, 'checkout', '-q', 'low')
    l2 = commit(work, 'b.txt', '1\n2\n', 'low 2')
  }
  g(work, 'checkout', '-q', 'main')
  if (mainMoves === 'other') commit(work, 'd.txt', 'd\n', 'main moves')
  if (mainMoves === 'conflict') commit(work, 'c.txt', 'main\n', 'main moves')
  if (mainMoves === 'near') commit(work, 'e.txt', lines({ 2: 'main changed line 2' }), 'main moves')
  g(work, 'merge', '-q', '--squash', 'low')
  g(work, 'commit', '-q', '-m', 'low (#1)')
  const squash = g(work, 'rev-parse', 'HEAD')
  g(work, 'push', '-q', 'origin', 'main', 'low', 'up', `${l2}:refs/pull/1/head`)
  // The person's own work in progress, which nothing here may touch
  g(work, 'checkout', '-q', '-b', 'mine', c0)
  writeFileSync(join(work, 'a.txt'), 'edited, not committed\n')
  writeFileSync(join(work, 'notes.txt'), 'untracked\n')
  patchState((s) => {
    s.prs['1'] = pr(1, { state: 'MERGED', headRefName: 'low', baseRefName: 'main', headRefOid: l2, mergeCommit: { oid: squash } })
    s.prs['2'] = pr(2, { headRefName: 'up', baseRefName: 'low', headRefOid: u2 })
  })
  return { work, origin, c0, l1, l2, u1, u2, squash, mainTip: squash }
}

/** What the person's checkout looks like: its branch, its head, its changes. Must not move. */
const checkout = (work: string) => ({ branch: g(work, 'branch', '--show-current'), head: g(work, 'rev-parse', 'HEAD'), status: g(work, 'status', '--porcelain') })
const leftovers = (work: string) => ({ worktrees: g(work, 'worktree', 'list').split('\n').length, refs: g(work, 'for-each-ref', 'refs/centralu-restack') })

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

// --- open_pr runs pnpm pre-pr first (#1181) --------------------------------------------------------

/**
 * A checkout whose remote is GitHub's address, rewritten to a bare repository made here (as for
 * rebase_stack), with a scripts/pre-pr.mjs standing for the repository's: it records how it was
 * called and which of the board's refs it saw, and answers what the test put in pre-pr-answer.json.
 */
function prePrCheckout() {
  const { work } = githubStandIn(root)
  commit(work, 'a.txt', 'a\n', 'base')
  g(work, 'checkout', '-q', '-b', 'feat/low')
  const low = commit(work, 'b.txt', 'b\n', 'low')
  g(work, 'checkout', '-q', '-b', 'feat/tools')
  const tools = commit(work, 'c.txt', 'c\n', 'tools')
  g(work, 'push', '-q', 'origin', 'main', 'feat/low', 'feat/tools')
  g(work, 'checkout', '-q', 'main')
  // The script is main's: committed and pushed, as the board fetches it (#1931)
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
      "  await new Promise((r) => setTimeout(r, hang))",
      "  child.kill()",
      "}",
      "process.stdout.write('progress on stdout\\n' + (existsSync(answer) ? readFileSync(answer, 'utf8') : 'not json') + '\\n')",
    ].join('\n'),
  )
  g(work, 'add', 'scripts')
  g(work, 'commit', '-q', '-m', 'pre-pr')
  g(work, 'push', '-q', 'origin', 'main')
  // What the checkout has out is an older one, which says nothing: the board must not run it
  writeFileSync(join(work, 'scripts/pre-pr.mjs'), "process.stdout.write(JSON.stringify({ error: 'the checkout copy of pre-pr ran' }) + '\\n')\n")
  return { work, low, tools }
}
const prePrCalls = () => (existsSync(join(root, 'pre-pr-calls.jsonl')) ? readFileSync(join(root, 'pre-pr-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; refs: string[]; script: string }) : [])
/** The folder main's script was written to, from the address the script recorded for itself */
const copyOf = (url: string) => /^(.*?cc-board-pre-pr-[^\\/]+)/.exec(fileURLToPath(url))![1]!
const prePrAnswers = (a: unknown) => writeFileSync(join(root, 'pre-pr-answer.json'), JSON.stringify(a))
/** The refs a call fetched under: refs/centralu-pre-pr/<one of its own>, read from its --head */
const spaceOf = (args: string[]) => /^(refs\/centralu-pre-pr\/[^/]+)\/feat\/tools$/.exec(args[args.indexOf('--head') + 1]!)![1]!
/** What pre-pr says held on a clean run of a stack with `heads` heads, every check run */
const passedAll = (heads: number) => ['lint on the changed files', `tsc at ${heads} head(s)`, 'no orphans', 'no dependency errors', 'the repository-wide guards', 'no new test passes without the change']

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
    // A second call fetches under another name: one call's clean-up never deletes what the other reads
    await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(spaceOf(prePrCalls()[1]!.args)).not.toBe(ns)
    // Nothing of the person's moved: the board's refs are gone, and the remote-tracking refs are as they were
    expect(g(c.work, 'for-each-ref', 'refs/centralu-pre-pr')).toBe('')
    expect(g(c.work, 'for-each-ref', 'refs/remotes')).toBe(tracking)
  })

  // #1931: a checkout out at an old commit ran its old script, and a check added since (lint) never ran, with nothing to say so
  it("runs main's pre-pr as just fetched, not the checkout's older copy, from a folder of its own that it removes", async () => {
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools })
    // A newer main, which the checkout has not pulled: its script is the one that runs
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
    // Gone with the refs; the checkout's index and files are as they were
    expect(existsSync(copyOf(run!.script))).toBe(false)
    expect(g(c.work, 'status', '--porcelain')).toBe('M scripts/pre-pr.mjs')
    expect(g(c.work, 'for-each-ref', 'refs/centralu-pre-pr')).toBe('')
  })

  it('says so, running nothing, when main has no pre-pr script', async () => {
    // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    const r = await runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main', script: 'scripts/not-there.mjs' })
    expect(r).toEqual({ ran: false, why: 'main on origin has no scripts/not-there.mjs', refsLeft: [] })
    expect(prePrCalls()).toEqual([])
    expect(g(c.work, 'for-each-ref', 'refs/centralu-pre-pr')).toBe('')
  })

  it('runs a script at the root of the repository, with the tree it sits in', async () => {
    // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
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

  it('answers that the script could not be written out, with its refs removed, instead of throwing', async () => {
    // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    // Not a missing file: git is not asked at all, and says why it failed
    const r = await runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main', script: 'scripts/bad\0name.mjs' })
    expect(r.ran).toBe(false)
    expect(r.why).toMatch(/^scripts\/bad\0name\.mjs of main on origin could not be written out to run: /)
    expect(r.refsLeft).toEqual([])
    expect(g(c.work, 'for-each-ref', 'refs/centralu-pre-pr')).toBe('')
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith(`cc-board-pre-pr-${process.pid}-`))).toEqual([])
  })

  it("removes the copies of main's script that a killed call left in the temporary folder, and only those of processes that ended", async () => {
    // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools })
    // The pid of a process that has ended, and a folder named so as a call killed outright leaves it (its finally never ran)
    const ended = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout
    const left = join(tmpdir(), `cc-board-pre-pr-${ended}-left`)
    // A call of this process that is still running, which runs side by side with the next one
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
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain(`## Verified\n\nTests.\n\n\`pnpm pre-pr\` passed at ${c.tools.slice(0, 10)}: lint on the changed files, tsc at 2 head(s), no orphans, no dependency errors, the repository-wide guards, no new test passes without the change.`)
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
    // The pre-pr status on the head pre-pr passed on, which queue_merge asks for (#1886)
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
    // Not judged, so deep: skipping pre-pr never lowers the review (#1259)
    expect(JSON.parse(writes()[0]!.stdin!).body).toContain('only documents.\nTier: deep (pnpm pre-pr was not run, so the paths were not judged).')
    expect(JSON.parse(writes().find((w) => w.args[3] === 'repos/ijun17/centralu/issues/900/labels')!.stdin!)).toEqual({ labels: ['tier:deep'] })
    // Skipped, the status says so and why, on the head the pull request opened at (#1886)
    expect(gh.state<State>().statuses).toEqual({ ['e'.repeat(40)]: [{ state: 'success', context: 'pre-pr', description: 'tier:deep; skipped: The new test guards a Windows path that this branch only documents.' }] })
  })

  // #2283: the app runs on the hub, and a session a hub started on another computer gave its own checkout as path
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

  // What that refusal advises holds: the checkout the app uses is not the one the branch was pushed from, and has never
  // seen the branch; pre-pr fetches it from the remote
  it('opens from a checkout that has never seen the branch, pushed from another one', async () => {
    const c = prePrCheckout()
    const own = join(root, 'the-apps-own')
    g(root, 'clone', '-q', join(root, 'origin.git'), own)
    g(own, 'remote', 'set-url', 'origin', 'https://github.com/ijun17/centralu.git')
    g(own, 'config', `url.${join(root, 'origin.git')}.insteadOf`, 'https://github.com/ijun17/centralu.git')
    // Pushed after the clone, from the session's worktree on the other computer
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
    // No answer file: the script prints no JSON
    const broken = await call('open_pr', { ...PR_PLAIN, path: c.work })
    expect(broken.isError).toBe(true)
    expect(broken.text).toMatch(/^Not opened: pnpm pre-pr did not run: scripts\/pre-pr\.mjs could not check: .*Give path \(a checkout of ijun17\/centralu\), or skipPrePr with the reason it cannot run\.$/)
    const fork = await call('open_pr', { ...PR_PLAIN, head: 'someone:feat/tools', path: c.work })
    expect(fork.text).toMatch(/^Not opened: pnpm pre-pr cannot fetch a fork's branch \(someone:feat\/tools\) here/)
    expect(writes()).toEqual([])
  })
})

// --- pre_pr: pre-pr again on a head pushed after open_pr (#1886) -------------------------------------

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
    expect(r.data.warnings).toEqual([`#7 was at ${read.slice(0, 7)} when read, and pre-pr ran on ${c.tools.slice(0, 7)}: the branch moved meanwhile. The status is on ${c.tools.slice(0, 7)}; run pre_pr again if that is not its head now.`])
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
    // The reason goes onto GitHub in the status, so it is held to the public text rules as the description is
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
  // What the test has seen end is not signalled afterwards: its number may be someone else's by then (#1308)
  let own = ownProcesses()
  const isAlive = (pid: number) => own.alive(pid)
  const until = async (what: string, ok: () => boolean, ms = 30_000 * SLOW) => {
    const end = Date.now() + ms
    while (!ok()) {
      if (Date.now() > end) throw new Error(`still waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  afterEach(() => {
    // A grandchild a failed test left running is the test's own process: stop it by its id, unless the test saw it end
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
      `Tests.\n\n\`pnpm pre-pr\` passed at ${c.tools.slice(0, 10)}: lint on the changed files, tsc at 1 head(s), no orphans, no dependency errors, the repository-wide guards.\nNot run, the revert check: The new test guards a Windows path this branch only documents.\nWarning (main): feat/tools does not contain main: 1 commit(s) behind.`,
    )
  })

  it.each(['tsc', 'orphans', 'deps', 'lint', 'repo-guards', 'store-step', 'readers', 'quality', 'quality-baseline', 'guards', 'revert'])('passes an exemption from %s on to pre-pr', async (check) => {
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
    await until('pre-pr to start its own child', () => grandchild() > 0)
    abort.abort()
    await outcome
    await until('the clean-up run', () => prePrCalls().some((x) => x.args[0] === '--cleanup'))
    const [run, cleanup] = prePrCalls()
    expect(cleanup!.args).toEqual(['--cleanup', run!.args[run!.args.indexOf('--run-id') + 1]])
    // The clean-up ran from main's copy too, and the copy is removed once it has
    expect(cleanup!.script).toBe(run!.script)
    await until("the copy to go", () => !existsSync(copyOf(run!.script)))
    await until('the grandchild to be stopped', () => !isAlive(grandchild()))
    // Long after pre-pr would have answered "passed", still nothing was opened
    await new Promise((r) => setTimeout(r, 1_500))
    expect(writes()).toEqual([])
    await until('the refs to go', () => g(c.work, 'for-each-ref', 'refs/centralu-pre-pr') === '')
  })

  it('stops pre-pr when it runs out of time, and says a ref it could not remove instead of swallowing it', async () => {
    // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
    const { runPrePr } = await import('../.centralu/apps/project-board/pre-pr.mjs')
    const c = prePrCheckout()
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools, hangMs: 60_000 })
    const late = await runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main', limitMs: 3_000 })
    expect(late.ran).toBe(false)
    expect(late.why).toBe('it was stopped: it did not finish within 3 s.')
    await until('the grandchild to be stopped', () => !isAlive(grandchild()))
    expect(prePrCalls().at(-1)!.args[0]).toBe('--cleanup')
    expect(prePrCalls().at(-1)!.script).toBe(prePrCalls().at(-2)!.script)
    expect(existsSync(copyOf(prePrCalls().at(-1)!.script))).toBe(false)

    // A ref locked while pre-pr runs cannot be deleted after: the answer names it
    prePrAnswers({ ok: true, findings: [], notes: [], heads: [], head: c.tools, hangMs: 2_000 })
    const answered = runPrePr({ dir: c.work, repo: 'ijun17/centralu', head: 'feat/tools', base: 'main', main: 'main' })
    await until('pre-pr to start', () => prePrCalls().length === 3)
    const head = prePrCalls()[2]!.args[prePrCalls()[2]!.args.indexOf('--head') + 1]!
    const lock = join(c.work, '.git', `${head}.lock`)
    writeFileSync(lock, '')
    const r = await answered
    rmSync(lock)
    expect(r.ran).toBe(true)
    expect(r.refsLeft).toHaveLength(1)
    expect(r.refsLeft[0]).toMatch(new RegExp(`^${head.replace(/[/-]/g, '\\$&')} \\(.*\\); remove it with git update-ref -d `))
  })
})
