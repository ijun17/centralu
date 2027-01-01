import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GIT_WRITE_TIMEOUT_MS } from '@cc/protocol'
import { SLOW } from '../../../../tooling/test-timing.js'

const READ_BOUND_MS = 1000 * SLOW
const HOOK_SECONDS = READ_BOUND_MS / 1000 + 1.5

const asked = vi.hoisted(() => new Map<string, number | undefined>())

vi.mock('./git-exec.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./git-exec.js')>()
  return {
    ...real,
    boundGit: (cwd: string): import('./git-exec.js').GitIn => {
      const at = real.boundGit(cwd)
      return {
        ...at,
        run: (args, opts = {}) => {
          asked.set(args[0]!, opts.timeout)
          return at.run(args, { timeout: READ_BOUND_MS, ...opts })
        },
      }
    },
  }
})

const { gitCommit, gitPush, gitStage } = await import('./git-write.js')
const { boundGit } = await import('./git-exec.js')

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

function sleepingHook(repo: string, name: string): void {
  const hook = join(repo, '.git', 'hooks', name)
  mkdirSync(join(repo, '.git', 'hooks'), { recursive: true })
  writeFileSync(hook, `#!/bin/sh\nsleep ${HOOK_SECONDS}\n`)
  chmodSync(hook, 0o755)
}

describe('a write outlasts the bound of a read (#980)', () => {
  let root: string

  it('commits through a pre-commit hook that takes longer than a read may', { timeout: 30_000 * SLOW }, async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-git-write-'))
    git(root, 'init', '-q')
    git(root, 'config', 'user.email', 'test@test')
    git(root, 'config', 'user.name', 'test')
    git(root, 'config', 'commit.gpgsign', 'false')
    writeFileSync(join(root, 'a.txt'), 'a\n')
    await gitStage(boundGit(root), ['a.txt'])
    sleepingHook(root, 'pre-commit')

    expect(await gitCommit(boundGit(root), 'first')).toEqual({ ok: true })
    expect(git(root, 'log', '--format=%s').trim()).toBe('first')
  })

  it('pushes through a pre-push hook that takes longer than a read may', { timeout: 30_000 * SLOW }, async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-git-write-'))
    const repo = join(root, 'repo')
    const remote = join(root, 'remote.git')
    mkdirSync(repo)
    git(root, 'init', '-q', '--bare', remote)
    git(repo, 'init', '-q')
    git(repo, 'config', 'user.email', 'test@test')
    git(repo, 'config', 'user.name', 'test')
    git(repo, 'config', 'commit.gpgsign', 'false')
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first')
    git(repo, 'remote', 'add', 'origin', remote)
    sleepingHook(repo, 'pre-push')

    expect(await gitPush(boundGit(repo))).toEqual({ ok: true })
    expect(git(remote, 'log', '--format=%s').trim()).toBe('first')
  })

  it('gives stage, commit and push ten minutes, as a clone gets', { timeout: 30_000 * SLOW }, async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-git-write-'))
    const repo = join(root, 'repo')
    const remote = join(root, 'remote.git')
    mkdirSync(repo)
    git(root, 'init', '-q', '--bare', remote)
    git(repo, 'init', '-q')
    git(repo, 'config', 'user.email', 'test@test')
    git(repo, 'config', 'user.name', 'test')
    git(repo, 'config', 'commit.gpgsign', 'false')
    git(repo, 'remote', 'add', 'origin', remote)
    writeFileSync(join(repo, 'a.txt'), 'a\n')
    asked.clear()
    await gitStage(boundGit(repo), ['a.txt'])
    expect(await gitCommit(boundGit(repo), 'first')).toEqual({ ok: true })
    expect(await gitPush(boundGit(repo))).toEqual({ ok: true })

    for (const sub of ['add', 'commit', 'push']) expect(asked.get(sub), sub).toBe(GIT_WRITE_TIMEOUT_MS)
  })
})
