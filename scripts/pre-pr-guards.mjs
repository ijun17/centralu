import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { nameStatus, textAtCommit } from './pre-pr-worktrees.mjs'

const [from, to] = process.argv.slice(2)
const root = process.cwd()
const declaration = join(root, 'tooling', 'guards.ts')
if (!existsSync(declaration)) process.stdout.write(`${JSON.stringify({ guards: null, changed: [] })}\n`)
else {
  const { GUARDS, changedGuards } = await import(pathToFileURL(declaration).href)
  const text = (commit, path) => textAtCommit(root, commit, path)
  const changes = nameStatus(root, from, to).map(({ status, path }) => ({
    path,
    before: () => (status === 'A' ? null : text(from, path)),
    after: () => (status === 'D' ? null : text(to, path)),
  }))
  process.stdout.write(`${JSON.stringify({ guards: GUARDS.map(({ test, tests }) => ({ test, tests })), changed: changedGuards(changes) })}\n`)
}
