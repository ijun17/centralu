import { otherPrs, prFiles } from './pre-pr-open-prs.mjs'
import { git } from './pre-pr-worktrees.mjs'

export const STEP_DIR = 'packages/agent-host/src/dev-services/store/migrations/'
const STEP_LINE = /^[ \t]*to:[ \t]*(\d+)[ \t]*,/

export function stepNumbers(text) {
  return [...String(text).matchAll(new RegExp(STEP_LINE.source, 'gm'))].map((m) => Number(m[1]))
}

export function stepsAddedByDiff(diff) {
  const added = new Set()
  const removed = new Set()
  let inSteps = false
  for (const line of String(diff).split('\n')) {
    if (line.startsWith('diff --git ')) inSteps = line.slice(line.lastIndexOf(' b/') + 3).startsWith(STEP_DIR)
    else if (inSteps && (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---')) {
      const m = STEP_LINE.exec(line.slice(1))
      if (m) (line[0] === '+' ? added : removed).add(Number(m[1]))
    }
  }
  return [...added].filter((n) => !removed.has(n)).sort((a, b) => a - b)
}

export function stepFindings({ added, onMain, others }) {
  const findings = []
  const ask = 'The Assistant assigns store step numbers (CONTRIBUTING.md): ask for a free one and renumber, or exempt this check with the reason it stands.'
  for (const n of added) {
    if (onMain.has(n)) findings.push({ check: 'store-step', message: `Store step ${n} is already on main (${onMain.get(n)}). ${ask}` })
    for (const pr of others) {
      if (pr.steps.includes(n)) findings.push({ check: 'store-step', message: `Store step ${n} is also added by open pull request #${pr.number} "${pr.title}" (${pr.head}): whichever lands second conflicts. ${ask}` })
    }
  }
  return findings
}

export function stepsAt(root, commit) {
  const found = new Map()
  let out = ''
  try {
    out = git(root, ['grep', '-n', '-E', '^[[:space:]]*to:[[:space:]]*[0-9]+[[:space:]]*,', commit, '--', STEP_DIR])
  } catch {
    return found
  }
  for (const l of out.split('\n').filter(Boolean)) {
    const [path, , ...text] = l.slice(commit.length + 1).split(':')
    const m = STEP_LINE.exec(text.join(':'))
    if (m) found.set(Number(m[1]), path.slice(STEP_DIR.length))
  }
  return found
}

export function otherPrsAddingSteps({ gh, root, listed, commits, names }) {
  const others = []
  for (const pr of otherPrs(listed, commits, names)) {
    if (!prFiles(gh, root, pr).some((f) => f.startsWith(STEP_DIR))) continue
    const steps = stepsAddedByDiff(gh(['pr', 'diff', String(pr.number)], root))
    if (steps.length) others.push({ number: pr.number, title: pr.title, head: pr.headRefName, steps })
  }
  return others
}
