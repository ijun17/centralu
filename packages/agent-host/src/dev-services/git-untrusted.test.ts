import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gitBranches, gitCommitDetail, gitDiff, gitIgnoredEntries, gitLog, gitLogPath, gitRevParse, gitStatusFiles, gitSummary } from './git.js'
import { gitCheckout } from './git-write.js'
import { gitBranchDelete, gitFetchBranch, gitWorktreeAdd, gitWorktreeDirty, gitWorktreeRemove, UNTRUSTED_NO_FETCH } from './git-worktree.js'
import { boundGit, gitArgv, runGit, WITHOUT_FILTER_OR_HOOK, type GitIn } from './git-exec.js'
import { listDir } from './fs.js'
import { invalidateFileIndex, searchFiles } from './file-search.js'
import { plantedRepo, type PlantedRepo } from './planted-repo.test-helpers.js'
import { fixtureGit, removeTree, tempRoot } from '../temp-dir.test-helpers.js'

const roots: string[] = []
afterEach(async () => {
  for (const r of roots.splice(0)) await removeTree(r)
  invalidateFileIndex()
})

function repo(opts: { processFilter?: boolean } = {}): PlantedRepo {
  const r = plantedRepo(opts)
  roots.push(r.root)
  return r
}

const at = (r: PlantedRepo, trusted: boolean): GitIn => boundGit(r.dir, trusted)

type Read = {
  name: string
  read: (r: PlantedRepo, g: GitIn) => Promise<unknown>
  answers: (result: unknown) => void
  trustedRuns: string[]
}

const READS: Read[] = [
  {
    name: 'gitSummary (projects.list, projects.gitStatus)',
    read: (_r, g) => gitSummary(g),
    answers: (s) => expect(s).toMatchObject({ isRepo: true, branch: 'main', changedFiles: 2 }),
    trustedRuns: ['clean', 'fsmonitor'],
  },
  {
    name: 'gitStatusFiles (git.status)',
    read: (_r, g) => gitStatusFiles(g),
    answers: (files) =>
      expect(files).toEqual([
        { path: 'a.txt', staged: false, status: 'M' },
        { path: 'new.txt', staged: false, status: '?' },
      ]),
    trustedRuns: ['clean', 'fsmonitor', 'hook-post-index-change'],
  },
  {
    name: 'the file tree (check-ignore)',
    read: (_r, g) => listDir(g, ''),
    answers: (entries) => expect(entries).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'ignored.log', ignored: true })])),
    trustedRuns: ['fsmonitor'],
  },
  {
    name: 'file search (ls-files --others)',
    read: (_r, g) => searchFiles(g, 'new', 20),
    answers: (hits) => expect(hits).toEqual(expect.arrayContaining([{ path: 'new.txt', name: 'new.txt' }])),
    trustedRuns: ['fsmonitor'],
  },
  {
    name: 'ignored entries (ls-files --ignored)',
    read: (_r, g) => gitIgnoredEntries(g, 50),
    answers: (entries) => expect(entries).toEqual([expect.objectContaining({ path: 'ignored.log' })]),
    trustedRuns: ['fsmonitor'],
  },
  {
    name: 'git.diff of a tracked file',
    read: (_r, g) => gitDiff(g, 'a.txt'),
    answers: (d) => expect((d as { diff: string }).diff).toContain('+changed in the copy'),
    trustedRuns: ['clean', 'fsmonitor', 'smudge', 'textconv'],
  },
  {
    name: 'git.diff of an untracked file (--no-index)',
    read: (_r, g) => gitDiff(g, 'new.txt'),
    answers: (d) => expect((d as { diff: string }).diff).toContain('+untracked'),
    trustedRuns: ['textconv'],
  },
  {
    name: 'git.commitDetail (show)',
    read: (r, g) => gitCommitDetail(g, r.signed),
    answers: (d) => expect(d).toMatchObject({ files: ['a.txt'], diff: expect.stringContaining('+signed') }),
    trustedRuns: ['gpg', 'smudge', 'textconv'],
  },
  {
    name: 'git.log',
    read: (r) => gitLog(r.dir),
    answers: (commits) => expect((commits as { subject: string }[]).map((c) => c.subject)).toEqual(['batch', 'signed', 'init']),
    trustedRuns: [],
  },
  {
    name: 'the log of a path',
    read: (_r, g) => gitLogPath(g, 'a.txt'),
    answers: (log) => expect(log).toMatchObject({ repo: true, commits: [{ subject: 'signed' }, { subject: 'init' }] }),
    trustedRuns: [],
  },
  {
    name: 'git.branches',
    read: (r) => gitBranches(r.dir),
    answers: (branches) => expect((branches as { name: string }[]).map((b) => b.name).sort()).toEqual(['main', 'signed', 'signed-ssh', 'signed-x509']),
    trustedRuns: [],
  },
  {
    name: 'the checkout dry run',
    read: (_r, g) => gitCheckout(g, 'main', { dryRun: true }),
    answers: (c) => expect(c).toEqual({ ok: false, conflicts: ['a.txt'] }),
    trustedRuns: ['fsmonitor'],
  },
  {
    name: 'the worktree dirty check',
    read: (_r, g) => gitWorktreeDirty(g),
    answers: (w) => expect(w).toEqual({ dirty: true, changedFiles: 2 }),
    trustedRuns: ['fsmonitor'],
  },
]

describe('git reads before trust run none of the repository’s programs (#407)', () => {
  it.each(READS)('$name', async ({ read, answers }) => {
    const r = repo()
    answers(await read(r, at(r, false)))
    expect(r.ran()).toEqual([])
  })

  it.each(READS.filter((r) => r.trustedRuns.length > 0))('$name, trusted, still runs them', async ({ read, trustedRuns }) => {
    const r = repo()
    await read(r, at(r, true))
    expect(r.ran()).toEqual(expect.arrayContaining(trustedRuns))
  })

  it('a long-running filter process does not start before trust, and does after', async () => {
    const r = repo({ processFilter: true })
    await gitStatusFiles(at(r, false))
    expect(r.ran()).toEqual([])
    await gitStatusFiles(at(r, true)).catch(() => [])
    expect(r.ran()).toContain('process')
  })

  it('git.log reaches gpg.program in this fixture when nothing locks it', () => {
    const r = repo()
    execFileSync('git', ['log', '-n3', '--pretty=format:%H'], { cwd: r.dir })
    expect(r.ran()).toEqual(['gpg'])
  })
})

describe('worktrees before trust (#407)', () => {
  it('refuses to create one, running nothing and leaving no branch behind', async () => {
    const r = repo()
    const path = join(r.root, 'wt')
    await expect(gitWorktreeAdd(at(r, false), path, 'centralu/untrusted')).rejects.toThrow(/trusted project/)
    expect(r.ran()).toEqual([])
    expect(existsSync(path)).toBe(false)
    expect(execFileSync('git', ['branch', '--list', 'centralu/untrusted'], { cwd: r.dir, encoding: 'utf8' })).toBe('')
  })

  it('a trusted project checks out as plain git does, hooks and filters included', async () => {
    const r = repo()
    const path = join(r.root, 'wt')
    await gitWorktreeAdd(at(r, true), path, 'centralu/trusted')
    expect(existsSync(join(path, 'a.txt'))).toBe(true)
    expect(r.ran()).toEqual(expect.arrayContaining(['hook-post-checkout', 'hook-reference-transaction', 'smudge']))
  })

  it("fetches nothing for an untrusted project's worktree: a fetch runs the repository's network settings", async () => {
    const r = repo()
    expect(await gitFetchBranch(at(r, false), 'origin', 'main')).toEqual({ why: UNTRUSTED_NO_FETCH })
    expect(r.ran()).toEqual([])
  })
})

describe('the worktree dirty check before trust (#407)', () => {
  it('counts a submodule as a change, since it cannot look inside', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cc-gitlink-'))
    roots.push(d)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: d, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(d, 'a.txt'), 'a\n')
    git('add', 'a.txt')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
    const sha = git('rev-parse', 'HEAD').trim()
    git('update-index', '--add', '--cacheinfo', `160000,${sha},nested`)
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'gitlink')

    expect((await gitSummary(d)).changedFiles).toBe(0)
    expect(await gitWorktreeDirty(d)).toEqual({ dirty: true, changedFiles: 1 })
  })
})

describe('filter drivers git cannot be told to turn off (#407)', () => {
  it('refuses the read instead of letting the driver through', async () => {
    const d = mkdtempSync(join(tmpdir(), 'cc-filter-name-'))
    roots.push(d)
    execFileSync('git', ['init', '-q'], { cwd: d })
    const config = join(d, '.git', 'config')
    const own = readFileSync(config)
    for (const kind of ['filter', 'hook']) {
      for (const name of [Buffer.from('a=b'), Buffer.from([0x61, 0xff, 0x62])]) {
        writeFileSync(config, Buffer.concat([own, Buffer.from(`[${kind} "`), name, Buffer.from('"]\n\tclean = cat\n')]))
        await expect(gitArgv(d, ['status'])).rejects.toThrow(/^git (filter|hook) "a.b" cannot be turned off/)
      }
    }
  })

  it('says so instead of an empty answer, and before it deletes a worktree', async () => {
    const { dir, root } = repo()
    const path = join(root, 'wt')
    fixtureGit(dir, ['worktree', 'add', '-q', path])
    writeFileSync(join(path, 'work.txt'), 'not committed\n')
    appendFileSync(join(dir, '.git', 'config'), '[filter "a=b"]\n\tclean = cat\n')
    for (const call of [() => gitDiff(dir, 'a.txt'), () => gitIgnoredEntries(dir), () => gitWorktreeRemove(dir, path, { resumable: true })]) {
      await expect(call()).rejects.toThrow('cannot be turned off')
    }
    expect(readFileSync(join(path, 'work.txt'), 'utf8')).toBe('not committed\n')
  })
})

describe('the calls made without the names of the filters and hooks', () => {
  const TAILS = [
    'HEAD', 'main', 'main.remote', 'main.remote other', '--count HEAD', '--output=made HEAD', 'user.name', 'user.name other', '-m', '-p', '-p HEAD', '-D signed', 'made', '-m made',
    'refs/heads/made refs/heads/main', 'add made', 'add made ../made', 'list',
  ]
  const callsOf = (form: string) => (form.endsWith('*') ? TAILS.map((tail) => form.replace('*', tail)) : [form]).map((call) => call.split(' '))
  const filesOf = (dir: string) =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort().map((name) => {
      const file = statSync(join(dir, name))
      return file.isFile() ? `${name} ${file.mtimeMs} ${readFileSync(join(dir, name), 'base64')}` : name
    })

  it('start none of the repository’s programs and write nothing', async () => {
    const r = repo({ processFilter: true })
    const origin = join(r.dir, '.git', 'refs', 'remotes', 'origin')
    mkdirSync(origin, { recursive: true })
    writeFileSync(join(origin, 'main'), `${r.signed}\n`)
    writeFileSync(join(origin, 'HEAD'), 'ref: refs/remotes/origin/main\n')
    for (const [key, value] of [['branch.main.remote', 'planted'], ['remote.origin.url', 'planted'], ['core.sshCommand', 'ssh']] as const) fixtureGit(r.dir, ['config', key, value])
    const before = filesOf(r.dir)
    for (const form of WITHOUT_FILTER_OR_HOOK) {
      let answered = 0
      for (const args of callsOf(form)) {
        expect((await gitArgv(r.dir, args)).join(' '), args.join(' ')).not.toContain('planted')
        await runGit(r.dir, args).then(() => answered++, () => {})
        expect(r.ran(), args.join(' ')).toEqual([])
        expect(filesOf(r.dir), args.join(' ')).toEqual(before)
      }
      expect(answered, form).toBeGreaterThan(0)
    }
  })

  const OTHERS = [
    'status', 'status --porcelain=v2', 'diff', 'show HEAD', 'log', 'ls-files', 'check-ignore a.txt', 'remote prune planted', 'symbolic-ref refs/heads/made refs/heads/main',
    'symbolic-ref --quiet --short refs/remotes/origin/HEAD refs/heads/main', 'branch -D signed', 'branch --force signed main', 'branch --all -m made',
    'worktree', 'worktree prune', 'worktree remove made', 'worktree repair', 'config user.name other', 'rev-parse --git-dir', 'rev-list --output=made HEAD',
  ]
  it('are no other calls: each of those gets the names', async () => {
    const { dir } = repo()
    for (const call of OTHERS) {
      expect(await gitArgv(dir, call.split(' ')), call).toEqual(expect.arrayContaining(['filter.planted.clean=', 'hook.planted.enabled=false']))
    }
  })
})

describe('git reads in a folder contact no remote', () => {
  const lacking = () => {
    const r = repo()
    r.leaveToRemote(`${r.signed}~1:a.txt`, `${r.signed}~1^{tree}`)
    return r
  }

  it('no kind of read asks the remote for what is not here, and a trusted project does', async () => {
    const r = lacking()
    for (const { name, read } of [...READS, { name: 'a commit that is not here', read: () => gitRevParse(r.dir, 'f'.repeat(40)) }]) {
      await read(r, at(r, false)).catch(() => {})
      expect(r.ran(), name).toEqual([])
    }
    await gitCommitDetail(at(r, true), r.signed).catch(() => {})
    expect(r.ran()).toContain('remote')
  })

  it('the log of a path in a trusted project asks the remote', async () => {
    const r = lacking()
    await gitLogPath(at(r, true), 'a.txt').catch(() => {})
    expect(r.ran()).toEqual(['remote'])
  })

  it('the log of a path in a trusted project checks no signature', async () => {
    const r = repo()
    expect((await gitLogPath(at(r, true), 'a.txt')).commits.map((c) => c.subject)).toEqual(['signed', 'init'])
    expect(r.ran()).toEqual([])
  })

  it('a remote named in the folder answers a trusted project only', async () => {
    const r = repo()
    expect(await gitArgv(r.dir, ['ls-remote'])).toContain('fetch.bundleURI=')
    await runGit(r.dir, ['ls-remote', 'planted']).catch(() => {})
    expect(r.ran()).toEqual([])
    await runGit(r.dir, ['ls-remote', 'planted'], { allowRepoPrograms: true }).catch(() => {})
    expect(r.ran()).toEqual(['remote'])
  })

  it('a commit that moves a submodule names both of its commits', async () => {
    const r = repo()
    const sub = join(r.dir, 'sub')
    fixtureGit(r.dir, ['init', '-q', '-b', 'main', sub])
    const [from = '', to = ''] = ['one', 'two'].map((text) => {
      writeFileSync(join(sub, 'f.txt'), `${text}\n`)
      fixtureGit(sub, ['add', '.'])
      fixtureGit(sub, ['commit', '-qm', text])
      return fixtureGit(sub, ['rev-parse', 'HEAD']).trim()
    })
    fixtureGit(sub, ['config', 'diff.external', fixtureGit(r.dir, ['config', 'diff.planted.command']).trim()])
    fixtureGit(r.dir, ['config', 'diff.submodule', 'diff'])
    const holding = (id: string, ...parent: string[]) => fixtureGit(r.dir, ['commit-tree', fixtureGit(r.dir, ['mktree'], { input: `160000 commit ${id}\tsub\n` }).trim(), ...parent, '-m', id]).trim()
    const moved = holding(to, '-p', holding(from))
    expect((await gitCommitDetail(at(r, false), moved)).diff).toContain(`-Subproject commit ${from}\n+Subproject commit ${to}`)
    expect(r.ran()).toEqual([])
    await gitCommitDetail(at(r, true), moved)
    expect(r.ran()).toContain('extdiff')
  })

  it('a branch is deleted without the hooks of the folder', async () => {
    const r = repo()
    expect(await gitArgv(r.dir, ['branch'])).toContain('hook.planted.enabled=false')
    await gitBranchDelete(at(r, false), 'signed')
    expect(await gitRevParse(r.dir, 'refs/heads/signed')).toBeNull()
    expect(r.ran()).toEqual([])
  })

  it('a partial clone is read as it is, and its worktree gets the files once it is trusted', async () => {
    const root = tempRoot('cc-partial-')
    roots.push(root)
    const [src, clone, path] = [join(root, 'src'), join(root, 'clone'), join(root, 'wt')]
    fixtureGit(root, ['init', '-q', '-b', 'main', src])
    fixtureGit(src, ['config', 'uploadpack.allowFilter', 'true'])
    writeFileSync(join(src, 'a.txt'), 'only there\n')
    fixtureGit(src, ['add', '.'])
    fixtureGit(src, ['commit', '-qm', 'init'])
    fixtureGit(root, ['clone', '-q', '--no-checkout', '--filter=blob:none', pathToFileURL(src).href, clone])
    await expect(gitCommitDetail(clone, 'HEAD')).rejects.toThrow()
    fixtureGit(src, ['commit', '-q', '--allow-empty', '-m', 'later'])
    const later = fixtureGit(src, ['rev-parse', 'HEAD']).trim()
    expect(await gitRevParse(clone, later)).toBeNull()
    expect(await gitRevParse(boundGit(clone, true), later)).toBe(later)
    await gitWorktreeAdd(boundGit(clone, true), path, 'centralu/partial')
    expect(readFileSync(join(path, 'a.txt'), 'utf8').trim()).toBe('only there')
  })
})
