/**
 * A worktree to review or test in, and taking it away again (#2607):
 *
 *   pnpm worktree add <folder> [<commit-ish>] [--branch <new branch>]
 *   pnpm worktree remove <folder>
 *
 * add: `git worktree add`, then `pnpm install --frozen-lockfile` in it: its node_modules is its own, linked from pnpm's store,
 * and nothing in it leads into the checkout (#2610 says why not a copy of the checkout's).
 * remove: every link or junction under the worktree is taken out without being followed, then git removes the worktree.
 * Never a recursive delete of our own: one that followed a junction into the checkout would empty its node_modules, and
 * where git refuses (the main checkout, a locked worktree) nothing is deleted.
 */
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { canonical, git, pnpm, unlinkLinks } from './pre-pr-worktrees.mjs'

const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { branch: { type: 'string' } } })
const [verb, folder, from] = positionals
// The shell's folder: pnpm runs a script in the package's own
const here = process.env.INIT_CWD || process.cwd()
const ROOT = canonical(git(here, ['rev-parse', '--show-toplevel']).trim())

function fail(text: string): never {
  console.error(`worktree: ${text}`)
  process.exit(1)
}

if (!folder || (verb !== 'add' && verb !== 'remove')) fail('usage: pnpm worktree add <folder> [<commit-ish>] [--branch <name>] | pnpm worktree remove <folder>')
const wt = resolve(here, folder)

if (verb === 'add') {
  if (existsSync(wt)) fail(`${wt} exists already`)
  git(ROOT, ['worktree', 'add', ...(opt.branch ? ['-b', opt.branch] : ['--detach']), wt, ...(from ? [from] : [])])
  try {
    pnpm(['install', '--frozen-lockfile'], wt)
  } catch (e) {
    fail(`${(e as Error).message}\nThe worktree is there without its dependencies: \`pnpm worktree remove ${wt}\` takes it away`)
  }
  console.log(`worktree: ready at ${wt}; take it away with \`pnpm worktree remove ${wt}\``)
} else {
  // `git worktree list` names the main checkout first: only the ones after it may go
  const linked = git(ROOT, ['worktree', 'list', '--porcelain'])
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .slice(1)
    .map((l) => canonical(l.slice('worktree '.length)))
  if (!linked.includes(canonical(wt))) fail(`${wt} is not a linked worktree of ${ROOT}`)
  unlinkLinks(canonical(wt))
  // A second look finds none, or nothing is removed: git's removal must never meet a link
  if (unlinkLinks(canonical(wt)) !== 0) fail(`a link came back under ${wt}; remove the links, then the worktree`)
  try {
    git(ROOT, ['worktree', 'remove', '--force', canonical(wt)])
  } catch (e) {
    fail(`git did not remove ${wt} (${(e as Error).message.trim().split('\n')[0]}); its links are out, nothing else was deleted`)
  }
  console.log(`worktree: removed ${wt}`)
}
