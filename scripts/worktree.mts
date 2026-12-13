import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { canonical, git, pnpm, unlinkLinksOut } from './pre-pr-worktrees.mjs'

const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { branch: { type: 'string' } } })
const [verb, folder, from] = positionals
const here = process.env.INIT_CWD || process.cwd()

function fail(text: string): never {
  console.error(`worktree: ${text}`)
  process.exit(1)
}

const gitSaid = (e: unknown) => String((e as { stderr?: string }).stderr || (e as Error).message).trim()

if (!folder || (verb !== 'add' && verb !== 'remove')) fail('usage: pnpm worktree add <folder> [<commit-ish>] [--branch <name>] | pnpm worktree remove <folder>')
const wt = resolve(here, folder)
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
