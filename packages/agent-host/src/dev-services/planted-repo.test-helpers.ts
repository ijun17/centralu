import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixtureGit, tempRoot } from '../temp-dir.test-helpers.js'

export type PlantedRepo = {
  dir: string
  root: string
  signed: string
  ran: () => string[]
}

const HOOKS = ['post-index-change', 'post-checkout', 'reference-transaction'] as const

export function plantedRepo(opts: { processFilter?: boolean } = {}): PlantedRepo {
  const root = tempRoot('cc-planted-')
  const src = join(root, 'src')
  const dir = join(root, 'copy')
  const markers = join(root, 'markers')
  const tools = join(root, 'tools')
  mkdirSync(src)
  mkdirSync(markers)
  mkdirSync(tools)
  const posix = (p: string) => p.replaceAll('\\', '/')
  const git = (...args: string[]) => fixtureGit(src, args)

  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  writeFileSync(join(src, 'a.txt'), 'hello\n')
  writeFileSync(join(src, 'c.txt'), 'unchanged\n')
  writeFileSync(join(src, '.gitattributes'), '*.txt filter=planted diff=planted\n')
  writeFileSync(join(src, '.gitignore'), 'ignored.log\n')
  git('add', '-A')
  git('commit', '-qm', 'init')

  writeFileSync(join(src, 'a.txt'), 'hello\nsigned\n')
  git('add', 'a.txt')
  const tree = git('write-tree').trim()
  const parent = git('rev-parse', 'HEAD').trim()
  const commit = [
    `tree ${tree}`,
    `parent ${parent}`,
    'author t <t@t> 1700000000 +0000',
    'committer t <t@t> 1700000000 +0000',
    'gpgsig -----BEGIN PGP SIGNATURE-----',
    ' ',
    ' iQEzBAABCAAdFiEE',
    ' -----END PGP SIGNATURE-----',
    '',
    'signed',
    '',
  ].join('\n')
  const signed = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: src, input: commit, encoding: 'utf8' }).trim()
  git('update-ref', 'refs/heads/main', signed)
  git('reset', '-q', '--hard')

  writeFileSync(join(src, '.gitattributes'), '*.txt filter=planted diff=planted\n*.dat filter=batch\n')
  writeFileSync(join(src, 'b.dat'), 'data\n')
  git('add', '.gitattributes', 'b.dat')
  git('commit', '-qm', 'batch')

  const script = (name: string, body: string) => {
    const path = join(tools, `${name}.sh`)
    writeFileSync(path, `#!/bin/sh\nprintf ran > "${posix(join(markers, name))}"\n${body}\n`)
    chmodSync(path, 0o755)
    return posix(path)
  }
  git('config', 'filter.planted.clean', script('clean', 'cat'))
  git('config', 'filter.planted.smudge', script('smudge', 'cat'))
  git('config', 'diff.planted.textconv', script('textconv', 'cat "$1"'))
  git('config', 'diff.planted.command', script('extdiff', 'exit 0'))
  git('config', 'core.fsmonitor', script('fsmonitor', 'exit 1'))
  git('config', 'log.showSignature', 'true')
  git('config', 'gpg.program', script('gpg', 'exit 1'))
  for (const hook of HOOKS) {
    const path = join(src, '.git', 'hooks', hook)
    writeFileSync(path, `#!/bin/sh\nprintf ran > "${posix(join(markers, `hook-${hook}`))}"\n`)
    chmodSync(path, 0o755)
  }
  if (opts.processFilter) git('config', 'filter.batch.process', script('process', 'exit 1'))

  cpSync(src, dir, { recursive: true })
  const later = new Date(Date.now() + 60_000)
  for (const name of ['c.txt', 'b.dat']) utimesSync(join(dir, name), later, later)
  writeFileSync(join(dir, 'a.txt'), 'hello\nsigned\nchanged in the copy\n')
  writeFileSync(join(dir, 'new.txt'), 'untracked\n')
  writeFileSync(join(dir, 'ignored.log'), 'ignored\n')
  if (readdirSync(markers).length > 0) throw new Error(`the fixture ran its own programs: ${readdirSync(markers).join(', ')}`)

  return { dir, root, signed, ran: () => readdirSync(markers).sort() }
}
