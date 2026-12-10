/**
 * The project board's contribution tools (#386 step 2): comment, file_issue, open_pr, commit_check and the private word
 * list. First the rules as pure functions (rules.mjs), held to this repository's own documents; then the app under the
 * real external-app runtime against a fake `gh` (project-board-contribute.test-helpers.ts). rebase_stack is in
 * project-board-rebase-stack.test.ts, open_pr's and pre_pr's pre-pr in project-board-pre-pr.test.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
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
  privateWordHits,
  publicTextProblems,
  subjectProblems,
  // @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
} from '../.centralu/apps/project-board/rules.mjs'
// @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
import { citedPlans, planItems, planSection } from '../.centralu/apps/project-board/plan-items.mjs'
import { SLOW } from './test-timing.js'
import { REPO_ROOT, TEMPLATE, CONVENTIONS, ref, root, pr, useBoardApp, runtime, call, ghCalls, writes, patchState, filesNamed } from './project-board-contribute.test-helpers.js'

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

describe('the board app carries the contribution procedure', { timeout: 60_000 * SLOW }, () => {
  useBoardApp()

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

