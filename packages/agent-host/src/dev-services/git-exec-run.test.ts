import { afterEach, describe, expect, it, vi } from 'vitest'
import { errorMessage } from '@cc/protocol'
import { execFailure } from './exec-error.js'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGit, streamGit, stopGitChildren } from './git-exec.js'
import { settle } from './process-tree.test-helpers.js'
import { ownProcesses, pidIn } from '../process.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { realOs } from '../os/real.js'
import { useWarmProcessTable } from '../os/process-table.test-helpers.js'

useWarmProcessTable()

const table = vi.hoisted(() => ({ unreadable: false, askedParentsFirst: 0 }))
vi.mock('../os/kill-tree.js', async (original) => {
  const real = await original<typeof import('../os/kill-tree.js')>()
  const os = real.leftoverOs(promisify(execFile))
  const endParentsFirst = (root: number) => (table.askedParentsFirst++, os.endParentsFirst!(root))
  const unreadable = { ...os, endParentsFirst, listProcesses: () => Promise.reject(Object.assign(new Error('timed out'), { killed: true })) }
  return {
    ...real,
    stopTreeWindows: (root: Parameters<typeof real.stopTreeWindows>[0], endRoot: Parameters<typeof real.stopTreeWindows>[1]) => real.stopTreeWindows(root, endRoot, table.unreadable ? unreadable : undefined),
    stopTreesWindows: (roots: Parameters<typeof real.stopTreesWindows>[0]) => real.stopTreesWindows(roots, table.unreadable ? unreadable : undefined),
  }
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

const shPath = (p: string) => JSON.stringify(p.replace(/\\/g, '/'))

describe("git's messages untranslated, text still UTF-8 (#982)", () => {
  let root: string
  afterEach(async () => {
    vi.unstubAllEnvs()
  })

  const german = () => {
    vi.stubEnv('LC_ALL', 'de_DE.UTF-8')
    vi.stubEnv('LANG', 'de_DE.UTF-8')
    vi.stubEnv('LANGUAGE', 'de')
  }

  it("gives git, and the hooks it runs, an untranslated UTF-8 locale whatever the host's", async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-git-locale-')))
    german()
    const env = await runGit(root, ['-c', 'alias.showenv=!env', 'showenv'], { allowRepoPrograms: true })
    const lcAll = env.split(/\r?\n/).find((line) => line.startsWith('LC_ALL='))
    expect(lcAll).toBe('LC_ALL=C.UTF-8')
  })
})

const BOUND = 5_000

describe('a git that runs past its time ends with what it started (#982)', () => {
  let root: string
  let childPid: number | undefined
  let own = ownProcesses()
  const alive = (pid: number) => own.alive(pid)
  afterEach(async () => {
    if (childPid !== undefined) own.end([childPid])
    childPid = undefined
    own = ownProcesses()
  })

  it("ends the hook's child and settles", { timeout: 30_000 * SLOW }, async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-git-timeout-')))
    const repo = join(root, 'repo')
    mkdirSync(repo)
    git(repo, 'init', '-q')
    git(repo, 'config', 'user.email', 'test@test')
    git(repo, 'config', 'user.name', 'test')
    git(repo, 'config', 'commit.gpgsign', 'false')
    const pidFile = join(root, 'child.pid')
    const child = join(root, 'child.cjs')
    writeFileSync(child, `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60_000)`)
    const hook = join(repo, '.git', 'hooks', 'pre-commit')
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true })
    writeFileSync(hook, `#!/bin/sh\n${shPath(process.execPath)} ${shPath(child)}\n`)
    chmodSync(hook, 0o755)

    const started = Date.now()
    const outcome = runGit(repo, ['commit', '--allow-empty', '-m', 'x'], { allowRepoPrograms: true, timeout: BOUND }).then(
      () => 'committed',
      (e: unknown) => (execFailure(e).timedOut ? 'timed out' : `failed: ${errorMessage(e)}`),
    )
    childPid = await pidIn(pidFile, 5_000)
    const answer = await outcome
    expect(Date.now() - started).toBeLessThan(20_000 * SLOW)
    expect(await settle(() => alive(childPid!), (up) => !up, 5_000 * SLOW)).toBe(false)
    expect(answer).toBe('timed out')
  })
})

describe('a git that runs past its time reports the bound, not its own words (#1842)', () => {
  let root: string

  function talkative(): { repo: string; said: string } {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-git-said-')))
    const repo = join(root, 'repo')
    mkdirSync(repo)
    git(repo, 'init', '-q')
    git(repo, 'config', 'user.email', 'test@test')
    git(repo, 'config', 'user.name', 'test')
    git(repo, 'config', 'commit.gpgsign', 'false')
    const said = join(root, 'said')
    const program = join(root, 'talk.cjs')
    writeFileSync(
      program,
      `const fs = require('node:fs')
console.error('fatal: it said this itself')
fs.writeFileSync(${JSON.stringify(said)}, 'x')
const bye = () => { console.error('fatal: and this when it was signalled'); process.exit(128) }
process.on('SIGTERM', bye)
process.on('SIGINT', bye)
setTimeout(() => {}, 60_000)`,
    )
    const script = `#!/bin/sh
${shPath(process.execPath)} ${shPath(program)}
`
    const hook = join(repo, '.git', 'hooks', 'pre-commit')
    mkdirSync(join(repo, '.git', 'hooks'), { recursive: true })
    writeFileSync(hook, script)
    chmodSync(hook, 0o755)
    return { repo, said }
  }

  it('runGit: the failure says the bound, with no output of its own', { timeout: 30_000 * SLOW }, async () => {
    const { repo, said } = talkative()
    const failed = await runGit(repo, ['commit', '--allow-empty', '-m', 'x'], { allowRepoPrograms: true, timeout: BOUND }).then(
      () => null,
      (e: unknown) => e,
    )
    expect(existsSync(said)).toBe(true)
    expect(failed).toMatchObject({ message: `git did not answer within ${BOUND} ms`, timedOut: true, stderr: '', stdout: '' })
  })

  it('streamGit: the failure says the bound, with no output of its own', { timeout: 30_000 * SLOW }, async () => {
    const { repo, said } = talkative()
    git(repo, 'config', 'core.fsmonitor', `${shPath(process.execPath)} ${shPath(join(root, 'talk.cjs'))}`)
    const failed = await streamGit(repo, ['status', '-z'], () => false, { allowRepoPrograms: true, timeout: BOUND }).then(
      () => null,
      (e: unknown) => e,
    )
    expect(existsSync(said)).toBe(true)
    expect(failed).toMatchObject({ timedOut: true, stderr: '' })
  })
})

describe('a git that is stopped takes its lock away (#982)', () => {
  let root: string

  function slowCommit(seconds: number): string {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-git-lock-')))
    git(root, 'init', '-q')
    git(root, 'config', 'user.email', 'test@test')
    git(root, 'config', 'user.name', 'test')
    git(root, 'config', 'commit.gpgsign', 'false')
    writeFileSync(join(root, 'a.txt'), 'a\n')
    git(root, 'add', 'a.txt')
    git(root, 'commit', '-q', '-m', 'one')
    writeFileSync(join(root, 'a.txt'), 'b\n')
    const hook = join(root, '.git', 'hooks', 'pre-commit')
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true })
    writeFileSync(hook, `#!/bin/sh\ntouch ${shPath(started(root))}\nsleep ${seconds}\n`)
    chmodSync(hook, 0o755)
    return root
  }

  const lock = (repo: string) => join(repo, '.git', 'index.lock')
  const started = (repo: string) => join(repo, 'hook-started')

  it.skipIf(process.platform === 'win32')('at its bound', { timeout: 30_000 * SLOW }, async () => {
    const repo = slowCommit(30)
    const failed = await runGit(repo, ['commit', '-a', '-m', 'two'], { allowRepoPrograms: true, timeout: 1_000 * SLOW }).then(
      () => null,
      (e: { timedOut?: boolean }) => e,
    )
    expect(failed).toMatchObject({ timedOut: true })
    expect(existsSync(lock(repo))).toBe(false)
  })

  async function commitStopped(stop: () => unknown, signal?: AbortSignal): Promise<{ outcome: string; signal?: unknown; repo: string; tableRead: boolean }> {
    const repo = slowCommit(30)
    const call = runGit(repo, ['commit', '-a', '-m', 'two'], { allowRepoPrograms: true, timeout: 120_000 * SLOW, signal }).then(
      () => ({ outcome: 'committed' }),
      (e: { signal?: unknown }) => ({ outcome: 'ended', signal: e.signal }),
    )
    expect(await settle(() => existsSync(started(repo)), Boolean, 20_000 * SLOW)).toBe(true)
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await stop()
      const ended = await call
      return { ...ended, repo, tableRead: !said.mock.calls.some(([m]) => String(m).includes('process table could not be read')) }
    } finally {
      said.mockRestore()
    }
  }

  const endedFirst = (r: { outcome: string; signal?: unknown; repo: string; tableRead: boolean }) => {
    expect(r.outcome).toBe('ended')
    if (process.platform === 'win32' && r.tableRead) expect(r.signal).toBe('SIGTERM')
    if (process.platform !== 'win32') expect(existsSync(lock(r.repo))).toBe(false)
    expect(git(r.repo, 'log', '--format=%s').trim()).toBe('one')
  }

  it('when the host stops: every git still running ends, itself first', { timeout: 60_000 * SLOW }, async () => {
    endedFirst(await commitStopped(() => stopGitChildren()))
  })

  it('when the host stops: every git still running is stopped in one go, and each ends', { timeout: 60_000 * SLOW }, async () => {
    const stopAll = vi.spyOn(realOs().processes, 'stopAll')
    try {
      const repos = [slowCommit(30), slowCommit(30)]
      const calls = repos.map((repo) =>
        runGit(repo, ['commit', '-a', '-m', 'two'], { allowRepoPrograms: true, timeout: 120_000 * SLOW }).then(
          () => 'committed',
          () => 'ended',
        ),
      )
      for (const repo of repos) expect(await settle(() => existsSync(started(repo)), Boolean, 20_000 * SLOW)).toBe(true)
      await stopGitChildren()
      expect(await Promise.all(calls)).toEqual(['ended', 'ended'])
      expect(stopAll).toHaveBeenCalledTimes(1)
      expect(stopAll.mock.calls[0]?.[0]).toHaveLength(2)
      for (const repo of repos) expect(git(repo, 'log', '--format=%s').trim()).toBe('one')
    } finally {
      stopAll.mockRestore()
    }
  })

  it.runIf(process.platform === 'win32').each(['the host stops', 'its caller aborts'])('when %s and the table cannot be read: git ends before what it started, and never commits', { timeout: 60_000 * SLOW }, async (why) => {
    table.unreadable = true
    table.askedParentsFirst = 0
    const abort = new AbortController()
    try {
      const r = await commitStopped(() => (why === 'the host stops' ? stopGitChildren() : abort.abort()), abort.signal)
      expect(r.tableRead).toBe(false)
      expect(table.askedParentsFirst).toBe(1)
      endedFirst(r)
    } finally {
      table.unreadable = false
    }
  })

  it('when its caller aborts: git ends, itself first', { timeout: 60_000 * SLOW }, async () => {
    const abort = new AbortController()
    endedFirst(await commitStopped(() => abort.abort(), abort.signal))
  })
})
