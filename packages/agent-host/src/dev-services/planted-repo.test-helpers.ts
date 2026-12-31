import { chmodSync, cpSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixtureGit, tempRoot } from '../temp-dir.test-helpers.js'

export type PlantedRepo = {
  dir: string
  root: string
  signed: string
  ran: () => string[]
  leaveToRemote: (...objects: string[]) => void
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
  const signedBy = (signature: string) => [
    `tree ${tree}`,
    `parent ${parent}`,
    'author t <t@t> 1700000000 +0000',
    'committer t <t@t> 1700000000 +0000',
    `gpgsig -----BEGIN ${signature}-----`,
    ' ',
    ' iQEzBAABCAAdFiEE',
    ` -----END ${signature}-----`,
    '',
    'signed',
    '',
  ].join('\n')
  const commitSignedBy = (signature: string) => fixtureGit(src, ['hash-object', '-t', 'commit', '-w', '--stdin'], { input: signedBy(signature) }).trim()
  const signed = commitSignedBy('PGP SIGNATURE')
  git('update-ref', 'refs/heads/main', signed)
  git('reset', '-q', '--hard')

  writeFileSync(join(src, '.gitattributes'), '*.txt filter=planted diff=planted\n*.dat filter=batch\n')
  writeFileSync(join(src, 'b.dat'), 'data\n')
  git('add', '.gitattributes', 'b.dat')
  git('commit', '-qm', 'batch')
  git('branch', 'signed', signed)
  git('branch', 'signed-x509', commitSignedBy('SIGNED MESSAGE'))
  git('branch', 'signed-ssh', commitSignedBy('SSH SIGNATURE'))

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
  git('config', 'gpg.x509.program', script('gpg-x509', 'exit 1'))
  git('config', 'gpg.ssh.program', script('gpg-ssh', 'exit 1'))
  git('config', 'gpg.ssh.allowedSignersFile', posix(join(root, 'signers')))
  git('config', 'branch.sort', 'signature:grade')
  git('config', 'hook.planted.command', script('hook-config', 'exit 0'))
  git('config', 'hook.planted.event', 'reference-transaction')
  git('config', 'core.repositoryFormatVersion', '1')
  git('config', 'extensions.partialClone', 'planted')
  git('config', 'remote.planted.promisor', 'true')
  git('config', 'remote.planted.url', posix(root))
  git('config', 'remote.planted.uploadpack', script('remote', 'exit 1'))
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

  const leaveToRemote = (...objects: string[]) => {
    for (const object of objects) {
      const id = fixtureGit(dir, ['rev-parse', object]).trim()
      rmSync(join(dir, '.git', 'objects', id.slice(0, 2), id.slice(2)))
    }
  }
  return { dir, root, signed, ran: () => readdirSync(markers).sort(), leaveToRemote }
}
