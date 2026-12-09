// pre-pr's `quality` and `quality-baseline` checks (scripts/pre-pr.mjs, #2626): the code-quality ratchet of scripts/quality.mjs
// on what a pull request changes, and quality-baseline.json's own rules. Two names, so that a raise of the baseline, exempted with
// its reason, leaves the code's findings on. The rules and why: docs/quality-ratchet.md.
//
// open_pr runs main's copy of this folder (scripts/pre-pr.mjs): import nothing from outside `scripts/`.
import { git, textAtCommit } from './pre-pr-worktrees.mjs'
import { BASELINE_FILE, baselineFindings, check, isQualitySource, packageOf, readText, sealedFrontDoors, typescriptOf } from './quality.mjs'

/** The real check, with the worktree's own typescript; `input` as scripts/quality.mjs's `check` takes it. Tests replace it. */
export const qualityRunner = (dir, input) => check({ ...input, ts: typescriptOf(dir), doors: sealedFrontDoors(dir) })

/** The baseline at a commit: null where there is none; an error that says so where it does not parse */
function baselineAt(root, commit) {
  const text = textAtCommit(root, commit, BASELINE_FILE)
  try {
    return text === null ? null : JSON.parse(text)
  } catch (e) {
    throw new Error(`${BASELINE_FILE} at ${commit.slice(0, 10)} does not parse (${e.message}): pnpm quality --baseline writes it`)
  }
}

/**
 * The step, on pre-pr's run `c`, for the checks of the two it wants. Its tools are fetched by npx, and the baseline is read from
 * the commits: one that cannot be had is the check not run, which refuses unless it is exempted.
 */
export function qualityStep(c) {
  const code = c.want('quality')
  let kept = c.want('quality-baseline')
  if (!c.changed.some((x) => isQualitySource(x.path) || x.path === BASELINE_FILE)) {
    c.notes.push('No source file the quality check reads is changed.')
    return
  }
  if (c.outOfTime(code ? 'quality' : 'quality-baseline', 'The quality check')) return
  const top = c.top()
  c.log('quality: complexity, copies and likeness of the touched files')
  let result
  let before
  let after
  try {
    ;[before, after] = kept ? [baselineAt(c.root, c.fork), baselineAt(c.root, c.at.head)] : [null, null]
  } catch (e) {
    c.notRun('quality-baseline', 'The quality baseline', e.message)
    kept = false
    if (!code) return
  }
  try {
    result = c.runners.quality(top, {
      paths: git(top, ['ls-files']).split('\n').filter(Boolean),
      read: readText(top),
      readBase: (path) => textAtCommit(c.root, c.fork, path),
      changed: c.changed,
      diff: git(c.root, ['diff', '--no-renames', '-U0', c.fork, c.at.head]),
      cruise: c.cruise(),
    })
  } catch (e) {
    for (const [want, check, what] of [[code, 'quality', 'The quality check'], [kept, 'quality-baseline', 'The quality baseline']]) if (want) c.notRun(check, what, e.message)
    return
  }
  const touchedPackages = [...new Set(c.changed.filter((x) => isQualitySource(x.path)).map((x) => packageOf(x.path)))]
  if (code) for (const message of result.findings) c.findings.push({ check: 'quality', message })
  const baseline = kept ? baselineFindings({ before, after, result, touchedPackages }) : { findings: [], notes: [] }
  for (const message of baseline.findings) c.findings.push({ check: 'quality-baseline', message })
  c.notes.push(...result.notes, ...baseline.notes)
}
