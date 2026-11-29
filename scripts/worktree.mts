/**
 * A worktree to review or test in, and taking it away again (#2607):
 *
 *   pnpm worktree add <folder> [<commit-ish>] [--branch <new branch>]
 *   pnpm worktree remove <folder>
 *
 * add: `git worktree add`, then `pnpm install --frozen-lockfile` in it: its node_modules is its own, linked from pnpm's store,
 * and nothing in it leads into the checkout (#2610 says why not a copy of the checkout's).
 * remove: only a linked worktree git would remove as it is (not locked, nothing uncommitted), checked before anything changes;
 * then the links that lead out of it (`unlinkLinksOut`), then `git worktree remove` without force. Never a recursive delete of
 * our own: one that followed a junction into the checkout would empty its node_modules.
 */
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { canonical, git, pnpm, unlinkLinksOut } from './pre-pr-worktrees.mjs'

const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { branch: { type: 'string' } } })
const [verb, folder, from] = positionals
// The shell's folder: pnpm runs a script in the package's own
const here = process.env.INIT_CWD || process.cwd()

function fail(text: string): never {
  console.error(`worktree: ${text}`)
  process.exit(1)
}

/** What git said when it refused */
const gitSaid = (e: unknown) => String((e as { stderr?: string }).stderr || (e as Error).message).trim()

if (!folder || (verb !== 'add' && verb !== 'remove')) fail('usage: pnpm worktree add <folder> [<commit-ish>] [--branch <name>] | pnpm worktree remove <folder>')
const wt = resolve(here, folder)
// `git worktree list` names the main checkout first, then the linked ones, each with `locked` when it is
const entries = git(here, ['worktree', 'list', '--porcelain'])
  .split(/\n\n/)
  .map((block) => block.split('\n'))
  .filter((lines) => lines[0]?.startsWith('worktree '))
  .map((lines) => ({ path: canonical(lines[0].slice('worktree '.length)), locked: lines.some((l) => l === 'locked' || l.startsWith('locked ')) }))
const main = entries[0]?.path ?? fail(`${here} is in no git checkout`)

if (verb === 'add') {
  if (existsSync(wt)) fail(`${wt} exists already`)
  try {
    git(main, ['worktree', 'add', ...(opt.branch ? ['-b', opt.branch] : ['--detach']), wt, ...(from ? [from] : [])])
  } catch (e) {
    fail(`git did not add it: ${gitSaid(e)}`)
  }
  try {
    pnpm(['install', '--frozen-lockfile'], wt)
  } catch (e) {
    fail(`${(e as Error).message}\nThe worktree is there without its dependencies: \`pnpm worktree remove ${wt}\` takes it away`)
  }
  console.log(`worktree: ready at ${wt}; take it away with \`pnpm worktree remove ${wt}\``)
} else {
  const entry = entries.slice(1).find((x) => x.path === canonical(wt))
  if (!entry) fail(`${wt} is not a linked worktree of ${main}`)
  if (entry.locked) fail(`${wt} is locked (\`git worktree unlock\` first); nothing was changed`)
  // As git writes it: its first column says staged, its second not
  const changes = git(wt, ['status', '--porcelain']).replace(/\n+$/, '')
  if (changes) fail(`${wt} has changes git would lose; commit or drop them first, nothing was changed:\n${changes}`)
  unlinkLinksOut(wt)
  try {
    git(main, ['worktree', 'remove', entry.path])
  } catch (e) {
    fail(`git did not remove ${wt}: ${gitSaid(e)}\nOnly its links that led out of it were taken out`)
  }
  console.log(`worktree: removed ${wt}`)
}
