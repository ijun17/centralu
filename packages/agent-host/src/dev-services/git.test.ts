import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { changedFileCount } from '@cc/protocol'
import { join } from 'node:path'
import { GIT_DIFF_MAX_CHARS, gitBranches, gitCommitDetail, gitCommitsSince, gitDiff, gitIgnoredEntries, gitLog, gitLogPath, gitRevParse, gitStatusFiles, gitSummary, isRepo } from './git.js'
import { gitCheckout, gitCommit, gitPush, gitStage } from './git-write.js'
import { gitWorktreeDirty } from './git-worktree.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { linkDir } from '../link.test-helpers.js'
import { boundGit } from './git-exec.js'
import { plantedRepo } from './planted-repo.test-helpers.js'
import { removeTree } from '../temp-dir.test-helpers.js'
import { gitSilentOn, SILENT } from './silent-git.test-helpers.js'

const dirs: string[] = []
const repo = () => {
  const d = mkdtempSync(join(tmpdir(), 'cc-git-'))
  dirs.push(d)
  const git = (...args: string[]) => execFileSync('git', args, { cwd: d })
  git('init', '-q')
  git('config', 'user.email', 'test@test')
  git('config', 'user.name', 'test')
  return { d, git }
}

function recordGitArgv(): { calls: () => string[][]; restore: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'cc-git-argv-'))
  dirs.push(dir)
  const log = join(dir, 'argv.log')
  if (process.platform === 'win32') return recordGitArgvTrace2(log)
  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  const shim = join(dir, 'bin')
  mkdirSync(shim)
  writeFileSync(
    join(shim, 'git'),
    `#!/bin/sh\nprintf '%s\\036' "$@" >> "${log}"\nprintf '\\n' >> "${log}"\nexec "${real}" "$@"\n`,
  )
  chmodSync(join(shim, 'git'), 0o755)
  writeFileSync(log, '')

  const previousPath = process.env.PATH
  process.env.PATH = `${shim}:${previousPath ?? ''}`
  return {
    calls: () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\u001e').slice(0, -1)),
    restore: () => {
      process.env.PATH = previousPath
    },
  }
}

function recordGitArgvTrace2(log: string): { calls: () => string[][]; restore: () => void } {
  const previous = process.env.GIT_TRACE2_EVENT
  process.env.GIT_TRACE2_EVENT = log
  return {
    calls: () =>
      (existsSync(log) ? readFileSync(log, 'utf8') : '')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { event: string; sid: string; argv?: string[] })
        .filter((e) => e.event === 'start' && !e.sid.includes('/'))
        .map((e) => e.argv!.slice(1)),
    restore: () => {
      if (previous === undefined) delete process.env.GIT_TRACE2_EVENT
      else process.env.GIT_TRACE2_EVENT = previous
    },
  }
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('gitStatusFiles — porcelain v2', () => {
  it('a renamed file comes out under its new name (the score field does not leak into the path)', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'old.txt'), 'the content needs to be long enough for git to recognize it as a rename\n'.repeat(5))
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    git('mv', 'old.txt', 'new name.txt')

    const files = await gitStatusFiles(boundGit(d))
    expect(files).toEqual([{ path: 'new name.txt', staged: true, status: 'R' }])
    expect(files.some((f) => f.path.includes('old.txt'))).toBe(false)
    await expect(gitStage(boundGit(d), files.map((f) => f.path))).resolves.toBeUndefined()
  })

  it('an ordinary change (1) comes out unchanged', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'a.txt'), 'v1\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    writeFileSync(join(d, 'a.txt'), 'v2\n')

    const files = await gitStatusFiles(boundGit(d))
    expect(files).toEqual([{ path: 'a.txt', staged: false, status: 'M' }])
  })
})

function fakeStatus(script: string): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'cc-git-status-'))
  dirs.push(dir)
  const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim()
  writeFileSync(join(dir, 'git'), `#!/bin/sh\nfor a in "$@"; do if [ "$a" = status ]; then ${script}; fi; done\nexec "${real}" "$@"\n`)
  chmodSync(join(dir, 'git'), 0o755)
  const previous = process.env.PATH
  process.env.PATH = `${dir}:${previous ?? ''}`
  return () => {
    process.env.PATH = previous
  }
}

describe('the change summary on a large or slow tree (#850 review of item 10)', () => {
  const posix = process.platform !== 'win32'

  it.skipIf(!posix)('counts an endless list of untracked files up to its cap, still a repository', async () => {
    const { d, git } = repo()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const restore = fakeStatus(
      `printf '# branch.oid 0\\0# branch.head main\\0'; i=0; while :; do printf '? new/%s-%0200d\\0' $i 0; i=$((i+1)); done`,
    )
    try {
      const summary = await gitSummary(boundGit(d), { cap: 1000 })
      expect(summary).toEqual({ isRepo: true, branch: 'main', changedFiles: 1000, more: true })
    } finally {
      restore()
    }
  }, 60_000 * SLOW)

  it.skipIf(!posix)('a status that does not answer in time is unknown, not "not a repository"', async () => {
    const { d, git } = repo()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const restore = fakeStatus('exec sleep 30')
    try {
      const summary = await gitSummary(boundGit(d), { timeoutMs: 500 })
      expect(summary.isRepo).toBe(true)
      expect(summary.unknown).toBe(true)
      expect((await gitWorktreeDirty(boundGit(d), { timeoutMs: 500 })).dirty).toBe(true)
    } finally {
      restore()
    }
  }, 30_000 * SLOW)

  it('a repository git refuses to read is an error, not "not a repository"', async () => {
    const { d, git } = repo()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('config', 'core.repositoryformatversion', '99')
    await expect(isRepo(boundGit(d))).rejects.toThrow(/repo version/)
    await expect(gitStatusFiles(boundGit(d))).rejects.toThrow(/repo version/)
    await expect(gitLog(boundGit(d))).rejects.toThrow(/repo version/)
    const plain = mkdtempSync(join(tmpdir(), 'cc-git-plain-'))
    try {
      expect(await isRepo(boundGit(plain))).toBe(false)
      expect(await gitStatusFiles(boundGit(plain))).toEqual([])
    } finally {
      rmSync(plain, { recursive: true, force: true })
    }
  })

  it('a repository with no commits has an empty history, the whole repository or a path', async () => {
    const { d } = repo()
    expect(await gitLog(boundGit(d))).toEqual([])
    expect(await gitLogPath(boundGit(d), 'sub')).toEqual({ repo: true, commits: [] })
  })

  it('stops at the cap with real git, and says there is more', async () => {
    const { d } = repo()
    mkdirSync(join(d, 'many'))
    for (let i = 0; i < 30; i++) writeFileSync(join(d, 'many', `f${i}.ts`), '')
    expect(await gitSummary(boundGit(d), { cap: 10 })).toMatchObject({ isRepo: true, changedFiles: 10, more: true })
    expect((await gitSummary(boundGit(d), { cap: 30 })).more).toBeUndefined()
  })

  it.skipIf(!posix)('reads git in English: a translated "not a git repository" is still no repository', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cc-not-git-'))
    dirs.push(d)
    const restore = fakeStatus(
      `if [ "\${LC_ALL%%.*}" = C ]; then echo 'fatal: not a git repository (or any of the parent directories): .git' >&2; else echo 'fatal: 깃 저장소가 아닙니다' >&2; fi; exit 128`,
    )
    const previous = process.env.LC_ALL
    process.env.LC_ALL = 'ko_KR.UTF-8'
    try {
      expect(await gitSummary(boundGit(d))).toEqual({ isRepo: false, branch: '', changedFiles: 0 })
    } finally {
      if (previous === undefined) delete process.env.LC_ALL
      else process.env.LC_ALL = previous
      restore()
    }
  })

  it.skipIf(!posix)('a worktree whose repository moved is no repository in the words of git 2.56 too', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cc-not-git-'))
    dirs.push(d)
    const restore = fakeStatus(`echo 'fatal: gitfile does not point to a valid repository: ${d}/.git' >&2; exit 128`)
    try {
      expect(await gitSummary(boundGit(d))).toEqual({ isRepo: false, branch: '', changedFiles: 0 })
    } finally {
      restore()
    }
  })

  it.skipIf(!posix)('takes no optional lock: the agent\'s own git add or commit is not refused for index.lock', async () => {
    const { d, git } = repo()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const seen = join(d, '..', `${d.split('/').pop()}-env`)
    dirs.push(seen)
    const restore = fakeStatus(`echo "$GIT_OPTIONAL_LOCKS" > '${seen}'; printf '# branch.head main\\0'; exit 0`)
    try {
      await gitSummary(boundGit(d))
      expect(readFileSync(seen, 'utf8').trim()).toBe('0')
    } finally {
      restore()
    }
  })

  it.skipIf(!posix)('ends when git ends, even if a process git started still holds its output', async () => {
    const { d, git } = repo()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const restore = fakeStatus(`sleep 20 & printf '# branch.head main\\0? a.ts\\0'; exit 0`)
    try {
      expect(await gitSummary(boundGit(d))).toEqual({ isRepo: true, branch: 'main', changedFiles: 1 })
    } finally {
      restore()
    }
  }, 10_000 * SLOW)

  it.skipIf(!posix)('ends when it stops git at the cap, even if a process git started still holds its output', async () => {
    const { d, git } = repo()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const restore = fakeStatus(`sleep 20 & printf '# branch.head main\\0'; i=0; while :; do printf '? new/%s\\0' $i; i=$((i+1)); done`)
    try {
      expect(await gitSummary(boundGit(d), { cap: 10 })).toEqual({ isRepo: true, branch: 'main', changedFiles: 10, more: true })
    } finally {
      restore()
    }
  }, 10_000 * SLOW)

  it.skipIf(!posix)('reads a path whose character is cut between two chunks of git\'s output as one path', async () => {
    const { d, git } = repo()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const restore = fakeStatus(`printf '# branch.head main\\0? \\352\\260'; sleep 0.3; printf '\\200.ts\\0? \\352\\260\\200.ts\\0'; exit 0`)
    try {
      expect(await gitSummary(boundGit(d))).toEqual({ isRepo: true, branch: 'main', changedFiles: 1 })
    } finally {
      restore()
    }
  })

  it.skipIf(!posix)('does not call a worktree the system denied clean', async () => {
    const { d, git } = repo()
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const restore = fakeStatus(`echo 'fatal: cannot open .git/index: Operation not permitted' >&2; exit 128`)
    try {
      expect((await gitSummary(boundGit(d))).denied).toBe(true)
      expect((await gitWorktreeDirty(boundGit(d))).dirty).toBe(true)
    } finally {
      restore()
    }
  })

  it('is still "not a repository" for a folder that is not one', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cc-not-git-'))
    dirs.push(d)
    expect(await gitSummary(boundGit(d))).toMatchObject({ isRepo: false, changedFiles: 0 })
  })

  it('counts a file staged for removal and still on disk once, as the panel does', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'a.ts'), 'a\n')
    git('add', '.')
    git('commit', '-qm', 'init')
    git('rm', '-q', '--cached', 'a.ts')
    expect(changedFileCount(await gitStatusFiles(boundGit(d)))).toBe(1)
    expect((await gitSummary(boundGit(d))).changedFiles).toBe(1)
  })
})

describe('the changed-file count (#850 item 10)', () => {
  it('is the panel list counted by path: a partly staged file once, each file of a new folder', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'a.ts'), 'one\n')
    git('add', '.')
    git('commit', '-qm', 'init')
    writeFileSync(join(d, 'a.ts'), 'two\n')
    git('add', 'a.ts')
    writeFileSync(join(d, 'a.ts'), 'three\n')
    mkdirSync(join(d, 'new'))
    writeFileSync(join(d, 'new', 'x.ts'), 'x\n')
    writeFileSync(join(d, 'new', 'y.ts'), 'y\n')

    const files = await gitStatusFiles(boundGit(d))
    expect(files).toHaveLength(4)
    expect(changedFileCount(files)).toBe(3)
    expect((await gitSummary(boundGit(d))).changedFiles).toBe(3)
  })
})

describe('git path containment', () => {
  it('rejects no-index diff paths outside a project subdirectory', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'tracked.txt'), 'base\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const sub = join(d, 'pkg')
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(d, 'outside.txt'), 'outside\n')

    await expect(gitDiff(boundGit(sub), '../outside.txt')).rejects.toThrow(/outside the project/i)
  })

  it('names the project root as the root, not as outside the project (#134)', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'tracked.txt'), 'base\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    for (const root of ['.', d, 'sub/..']) {
      await expect(gitDiff(boundGit(d), root)).rejects.toThrow('Path is the project root, not a file in it')
    }
  })

  it('treats option-looking filenames as paths when diffing and staging', async () => {
    const { d } = repo()
    const name = '--output=owned.patch'
    writeFileSync(join(d, name), 'content\n')

    const argv = recordGitArgv()
    try {
      const diff = await gitDiff(boundGit(d), name)
      expect(diff.diff).toContain('content')
      await expect(gitStage(boundGit(d), [name])).resolves.toBeUndefined()
      expect(await gitStatusFiles(boundGit(d))).toEqual([{ path: name, staged: true, status: 'A' }])
    } finally {
      argv.restore()
    }

    const carrying = argv.calls().filter((args) => args.some((a) => a.includes('owned.patch')))
    expect(carrying.length).toBeGreaterThan(0)
    for (const args of carrying) {
      expect(args.indexOf('--')).toBeGreaterThanOrEqual(0)
      expect(args.indexOf('--')).toBeLessThan(args.findIndex((a) => a.includes('owned.patch')))
    }
  })

  it('rejects symlinked no-index diff paths whose target leaves the project', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'tracked.txt'), 'base\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const outside = mkdtempSync(join(tmpdir(), 'cc-git-outside-'))
    dirs.push(outside)
    writeFileSync(join(outside, 'secret.txt'), 'secret\n')
    linkDir(outside, join(d, 'linked-out'))

    await expect(gitDiff(boundGit(d), 'linked-out/secret.txt')).rejects.toThrow(/outside the project/i)
    await expect(gitStage(boundGit(d), ['linked-out/secret.txt'])).rejects.toThrow(/outside the project/i)
  })


  it('rejects git pathspec magic instead of letting it widen selection', async () => {
    const { d } = repo()
    writeFileSync(join(d, 'a.txt'), 'a\n')
    writeFileSync(join(d, 'b.txt'), 'b\n')

    await expect(gitDiff(boundGit(d), ':(glob)*.txt')).rejects.toThrow(/invalid git path/i)
    await expect(gitStage(boundGit(d), [':(glob)*.txt'])).rejects.toThrow(/invalid git path/i)
  })

  it('treats wildcard-looking paths literally instead of as git pathspec globs', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'a.txt'), 'a\n')
    writeFileSync(join(d, 'b.txt'), 'b\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    writeFileSync(join(d, 'a.txt'), 'changed\n')
    writeFileSync(join(d, 'b.txt'), 'changed\n')

    const diff = await gitDiff(boundGit(d), '*.txt')
    expect(diff.diff).toBe('')
    await expect(gitStage(boundGit(d), ['*.txt'])).rejects.toThrow(/pathspec/i)
    expect(await gitStatusFiles(boundGit(d))).toEqual([
      { path: 'a.txt', staged: false, status: 'M' },
      { path: 'b.txt', staged: false, status: 'M' },
    ])
  })

  it('rejects stage paths outside the project', async () => {
    const { d } = repo()

    await expect(gitStage(boundGit(d), ['../outside.txt'])).rejects.toThrow(/outside the project/i)
  })
})

describe('a .. past a symlink cannot reveal an outside file\'s content (#119)', () => {
  it('the diff is rejected', async () => {
    const { d } = repo()
    const outside = mkdtempSync(join(tmpdir(), 'cc-git-outside-'))
    dirs.push(outside)
    writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE SECRET')
    mkdirSync(join(d, 'sub', 'deep'), { recursive: true })
    mkdirSync(join(d, 'sub', 'evil'), { recursive: true })
    linkDir(join(d, 'sub', 'deep'), join(d, 'link'))
    linkDir(outside, join(d, 'evil'))

    await expect(gitDiff(boundGit(d), 'link/../evil/secret.txt')).rejects.toThrow(/outside the project/i)
  })
})

describe('a name git is asked for (#3579)', () => {
  const withCommit = () => {
    const { d, git } = repo()
    git('checkout', '-q', '-b', 'main')
    writeFileSync(join(d, 'f.txt'), 'f\n')
    git('add', '.')
    git('commit', '-q', '-m', 'one')
    const ask = (ref: string) => gitRevParse(boundGit(d), ref)
    const said = (...args: string[]) => git(...args).toString().trim()
    return { d, git, ask, said }
  }

  it('is its commit, through an annotated tag too', async () => {
    const { git, ask, said } = withCommit()
    git('tag', '-a', 'v1', '-m', 'v1')
    const head = said('rev-parse', 'HEAD')
    expect(await Promise.all(['main', 'refs/heads/main', 'HEAD', 'v1', head].map(ask))).toEqual(Array(5).fill(head))
  })

  it('is not there when git says so: no such name, no commit yet, nothing that is a commit', async () => {
    const { git, ask } = withCommit()
    git('tag', 'file', 'HEAD:f.txt')
    const nothing = ['none', 'refs/heads/none', 'refs/remotes/origin/main', 'HEAD~9', 'f'.repeat(40), 'a b', '-x', '--all', 'main:f.txt', 'file', 'main@{upstream}']
    expect(await Promise.all(nothing.map(async (ref) => [ref, await ask(ref)]))).toEqual(nothing.map((ref) => [ref, null]))
    expect(await gitRevParse(boundGit(repo().d), 'HEAD')).toBeNull()
  })

  it.each<[string, RegExp, (d: string, objectFile: string, sha: string) => void]>([
    ['whose commit is missing', /bad object refs\/heads\/main/, (_d, objectFile) => rmSync(objectFile)],
    ['whose commit is an empty file', /object file .* is empty/, (_d, objectFile) => (chmodSync(objectFile, 0o644), writeFileSync(objectFile, ''))],
    ['whose own file is empty', /ignoring broken ref refs\/heads\/main/, (d) => writeFileSync(join(d, '.git', 'refs', 'heads', 'main'), '')],
  ])('%s is not taken for one that is not there', async (_what, reason, damage) => {
    const { d, ask, said } = withCommit()
    const sha = said('rev-parse', 'HEAD')
    damage(d, join(d, '.git', 'objects', sha.slice(0, 2), sha.slice(2)), sha)
    await expect(ask('main')).rejects.toThrow(reason)
    await expect(ask('refs/heads/main')).rejects.toThrow(reason)
    expect(await ask('none')).toBeNull()
  })

  it('a HEAD detached at a commit that is missing is damage too, in a repository that is not new', async () => {
    const { d, git, ask, said } = withCommit()
    const sha = said('rev-parse', 'HEAD')
    git('checkout', '-q', '--detach')
    rmSync(join(d, '.git', 'objects', sha.slice(0, 2), sha.slice(2)))
    await expect(ask('HEAD')).rejects.toThrow(/bad object HEAD/)
    await expect(gitLog(boundGit(d))).rejects.toThrow(/bad object HEAD/)
  })

  it('is not "not there" when git did not answer: a history is not shown as empty, no branch is switched to', async () => {
    const { d, git, ask } = withCommit()
    const head = gitSilentOn(/^(log|rev-parse .*HEAD)/)
    await expect(ask('HEAD')).rejects.toThrow(SILENT)
    await expect(gitLog(boundGit(d))).rejects.toThrow(SILENT)
    head.answersAgain()
    git('branch', 'side')
    gitSilentOn(/refs\/heads\/side/)
    expect(await gitCheckout(boundGit(d), 'side')).toEqual({ ok: false, message: SILENT, conflicts: [] })
  })
})

describe('branches with a remote (#175)', () => {
  const withOrigin = () => {
    const { d: upstream, git: up } = repo()
    up('checkout', '-q', '-b', 'main')
    writeFileSync(join(upstream, 'f.txt'), 'original\n')
    up('add', '.')
    up('commit', '-q', '-m', 'init')
    up('branch', 'release')
    const d = mkdtempSync(join(tmpdir(), 'cc-git-clone-'))
    dirs.push(d)
    execFileSync('git', ['clone', '-q', upstream, d])
    const git = (...args: string[]) => execFileSync('git', args, { cwd: d }).toString()
    git('config', 'user.email', 'test@test')
    git('config', 'user.name', 'test')
    git('branch', 'feature/login')
    return { d, git }
  }

  it('sorts local and remote by the full ref, and drops the remote HEAD alias', async () => {
    const { d } = withOrigin()
    const list = await gitBranches(boundGit(d))
    expect(list.map((b) => [b.name, b.remote])).toEqual([
      ['feature/login', false],
      ['main', false],
      ['origin/main', true],
      ['origin/release', true],
    ])
    expect(list.find((b) => b.name === 'main')).toMatchObject({ current: true, upstream: 'origin/main' })
  })

  it('picking a remote branch makes a tracking branch instead of detaching HEAD', async () => {
    const { d, git } = withOrigin()
    await expect(gitCheckout(boundGit(d), 'origin/release')).resolves.toEqual({ ok: true, conflicts: [] })
    expect(git('symbolic-ref', '--short', 'HEAD').trim()).toBe('release')
    expect(git('rev-parse', '--abbrev-ref', 'release@{upstream}').trim()).toBe('origin/release')
  })

  it('a branch with an odd name is pushed under that name', async () => {
    const { d, git } = withOrigin()
    git('update-ref', 'refs/heads/-n0', 'HEAD')
    git('symbolic-ref', 'HEAD', 'refs/heads/-n0')
    expect(await gitPush(boundGit(d))).toEqual({ ok: true })
    expect((await gitBranches(boundGit(d))).find((b) => b.current)).toMatchObject({ name: '-n0', upstream: 'origin/-n0' })
  })

  it('a branch named like an option is switched to, not run as one', async () => {
    const { d, git } = withOrigin()
    git('update-ref', 'refs/heads/-f', 'HEAD')
    writeFileSync(join(d, 'f.txt'), 'unsaved agent work\n')
    expect((await gitBranches(boundGit(d))).map((b) => b.name)).toContain('-f')

    await expect(gitCheckout(boundGit(d), '-f')).resolves.toEqual({ ok: true, conflicts: [] })
    expect(readFileSync(join(d, 'f.txt'), 'utf8')).toBe('unsaved agent work\n')
    expect(git('symbolic-ref', '--short', 'HEAD').trim()).toBe('-f')
  })
})

describe('Korean file names in git output (#176)', () => {
  it('the diff header carries the name as written', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, '한글파일.md'), 'v1\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    writeFileSync(join(d, '한글파일.md'), 'v2\n')

    const { diff } = await gitDiff(boundGit(d), '한글파일.md')
    expect(diff.split('\n')[0]).toBe('diff --git a/한글파일.md b/한글파일.md')
  })
})

describe('commit detail and commit errors (#160)', () => {
  it('a clean merge shows what it brought in from the merged branch', async () => {
    const { d, git } = repo()
    git('checkout', '-q', '-b', 'main')
    writeFileSync(join(d, 'a.txt'), 'a\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    git('checkout', '-q', '-b', 'side')
    writeFileSync(join(d, 'b.txt'), 'b\n')
    git('add', '.')
    git('commit', '-q', '-m', 'side')
    git('checkout', '-q', 'main')
    writeFileSync(join(d, 'c.txt'), 'c\n')
    git('add', '.')
    git('commit', '-q', '-m', 'main moves on')
    git('merge', '-q', '--no-edit', 'side')
    const merge = git('rev-parse', 'HEAD').toString().trim()

    const detail = await gitCommitDetail(boundGit(d), merge)
    expect(detail.files).toEqual(['b.txt'])
    expect(detail.diff).toContain('+++ b/b.txt')
  })

  it('a commit with nothing to commit says why', async () => {
    const { d, git } = repo()
    writeFileSync(join(d, 'a.txt'), 'a\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')

    const r = await gitCommit(boundGit(d), 'my message')
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/nothing to commit/)
  })
})

describe('the diff cap counts characters and is one named value (#134)', () => {
  it('maxChars cuts at that many characters even when the bytes are several times more', async () => {
    const { d } = repo()
    writeFileSync(join(d, '한글.txt'), '가나다라마바사아자차카타파하\n'.repeat(200))
    const { diff, truncated } = await gitDiff(boundGit(d), '한글.txt', { maxChars: 1_000 })
    expect(truncated).toBe(true)
    expect(diff.length).toBe(1_000)
    expect(Buffer.byteLength(diff, 'utf8')).toBeGreaterThan(2_000)
  })

  it('both the working diff and the commit diff stop at GIT_DIFF_MAX_CHARS', async () => {
    const { d, git } = repo()
    const big = Array.from({ length: 40_000 }, (_, i) => `line-${String(i).padStart(6, '0')}`).join('\n') + '\n'
    writeFileSync(join(d, 'big.txt'), big)
    const working = await gitDiff(boundGit(d), 'big.txt')
    expect(working).toMatchObject({ truncated: true })
    expect(working.diff.length).toBe(GIT_DIFF_MAX_CHARS)
    git('add', '.')
    git('commit', '-q', '-m', 'big')
    const sha = git('rev-parse', 'HEAD').toString().trim()
    const detail = await gitCommitDetail(boundGit(d), sha)
    expect(detail.truncated).toBe(true)
    expect(detail.diff.length).toBe(GIT_DIFF_MAX_CHARS)
  })
})

describe('the sizes of ignored entries', () => {
  it('measures them without running a du planted in the project', async () => {
    const { d } = repo()
    writeFileSync(join(d, '.gitignore'), 'build/\n')
    mkdirSync(join(d, 'build', 'deep'), { recursive: true })
    writeFileSync(join(d, 'build', 'a.bin'), Buffer.alloc(1000))
    writeFileSync(join(d, 'build', 'deep', 'b.bin'), Buffer.alloc(500))
    for (const name of ['du.exe', 'du']) {
      try {
        linkSync(process.execPath, join(d, name))
      } catch {
        copyFileSync(process.execPath, join(d, name))
      }
    }
    const noCwd = process.env.NoDefaultCurrentDirectoryInExePath
    delete process.env.NoDefaultCurrentDirectoryInExePath
    let entries
    try {
      entries = await gitIgnoredEntries(boundGit(d))
    } finally {
      if (noCwd !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = noCwd
    }
    expect(entries.find((e) => e.path === 'build/')?.bytes).toBeGreaterThanOrEqual(1500)
  })
})

describe('reads that must not ask more than they need', () => {
  it('a log checks no signature, whatever the repository says', async () => {
    const r = plantedRepo()
    try {
      expect((await gitLogPath(boundGit(r.dir), 'a.txt')).commits.map((c) => c.subject)).toEqual(['signed', 'init'])
      expect(r.ran()).toEqual([])
    } finally {
      await removeTree(r.root)
    }
  })

  it('looking for the commits a command named asks no remote for one that is not here', async () => {
    const r = plantedRepo()
    try {
      expect(await gitCommitsSince(boundGit(r.dir), 1_600_000_000_000, [r.signed, 'f'.repeat(40)])).toEqual([r.signed])
      expect(r.ran()).toEqual([])
    } finally {
      await removeTree(r.root)
    }
  })
})
