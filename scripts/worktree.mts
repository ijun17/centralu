import { isAbsolute, relative, resolve, sep } from 'node:path'
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { canonical, git, pnpm, unlinkLinksOut } from './pre-pr-worktrees.mjs'

const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { branch: { type: 'string' }, leftover: { type: 'boolean' } } })
const [verb, folder, from] = positionals
const here = process.env.INIT_CWD || process.cwd()

function fail(text: string): never {
  console.error(`worktree: ${text}`)
  process.exit(1)
}

const gitSaid = (e: unknown) => String((e as { stderr?: string }).stderr || (e as Error).message).trim()

if (!folder || (verb !== 'add' && verb !== 'remove')) fail('usage: pnpm worktree add <folder> [<commit-ish>] [--branch <name>] | pnpm worktree remove <folder> [--leftover]')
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
  if (!entry && opt.leftover && existsSync(wt)) removeLeftover(wt)
  if (!entry) fail(`${wt} is not a linked worktree of ${main}${existsSync(wt) ? `; if it is what a worktree's removal left behind, \`pnpm worktree remove ${wt} --leftover\` removes it` : ''}`)
  if (entry.locked) fail(`${wt} is locked (\`git worktree unlock\` first); nothing was changed`)
  const changes = git(wt, ['status', '--porcelain']).replace(/\n+$/, '')
  if (changes) fail(`${wt} has changes git would lose; commit or drop them first, nothing was changed:\n${changes}`)
  unlinkLinksOut(wt)
  try {
    git(main, ['-c', 'core.longpaths=true', 'worktree', 'remove', entry.path])
  } catch (e) {
    fail(`git did not remove ${wt}: ${gitSaid(e)}\nOnly its links that led out of it were taken out`)
  }
  if (existsSync(wt)) fail(`git removed ${wt} from its worktrees, but the folder is still there: \`pnpm worktree remove ${wt} --leftover\` removes what is left`)
  console.log(`worktree: removed ${wt}`)
}

function removeLeftover(given: string): never {
  const within = (outer: string, inner: string) => {
    const rel = relative(outer, inner)
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  }
  if (lstatSync(given).isSymbolicLink()) fail(`${given} is a link, not a folder; nothing was changed`)
  const folder = canonical(given)
  if (existsSync(resolve(folder, '.git'))) fail(`${folder} holds a repository or worktree of its own (.git); nothing was changed`)
  const held = [...entries.map((x) => x.path), canonical(here)].find((p) => within(folder, p))
  if (held) fail(`${folder} holds ${held}, which is not a leftover; nothing was changed`)
  const repository = repositoryOf(folder)
  if (repository && !entries.some((x) => x.path === repository)) fail(`${folder} is inside the repository ${repository}; nothing was changed`)
  const owner = entries.find((x) => within(x.path, folder))
  if (owner && git(owner.path, ['ls-files', '--', folder]).trim()) fail(`${folder} holds files ${owner.path} tracks; nothing was changed`)
  const tracked = new Set(git(main, ['ls-files']).split('\n').filter(Boolean).map((f) => f.split('/')[0]))
  const foreign = readdirSync(folder, { withFileTypes: true }).filter((e) => !tracked.has(e.name) && !ignoredAtTop(e.isDirectory() ? `${e.name}/` : e.name)).map((e) => e.name)
  if (foreign.length) fail(`${folder} holds ${foreign.slice(0, 5).join(', ')}, which a checkout of ${main} does not; nothing was changed`)
  unlinkLinksOut(folder)
  rmSync(folder, { recursive: true, force: true })
  if (existsSync(folder)) fail(`${folder} is still there after its removal`)
  console.log(`worktree: removed ${folder}, which git no longer listed as a worktree`)
  process.exit(0)
}

function repositoryOf(folder: string): string | null {
  try {
    return canonical(git(folder, ['rev-parse', '--show-toplevel']).trim())
  } catch {
    return null
  }
}

function ignoredAtTop(name: string): boolean {
  try {
    git(main, ['check-ignore', '-q', '--no-index', '--', name])
    return true
  } catch {
    return false
  }
}
