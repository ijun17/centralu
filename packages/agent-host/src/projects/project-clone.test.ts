import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { fixtureGit, namedFolder, removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { boundGit } from '../dev-services/git-exec.js'
import { gitSilentOn, SILENT } from '../dev-services/silent-git.test-helpers.js'
import { cloneArgs, cloneFailure, startBranch } from './project-clone.js'

describe('the clone command', () => {
  it('ends options before the address, clones no submodules, and allows neither ext:: nor file://', () => {
    const args = cloneArgs('https://host/a.git', '/d/a', 'dev')
    expect(args).toEqual(['-c', 'protocol.ext.allow=never', '-c', 'protocol.file.allow=never', 'clone', '--branch', 'dev', '--', 'https://host/a.git', '/d/a'])
    expect(args.join(' ')).not.toMatch(/recurse|submodule/)
    expect(cloneArgs('https://host/a.git', '/d/a')).not.toContain('--branch')
  })
})

describe('why a clone failed, in one sentence', () => {
  const url = 'https://host/a.git'
  it('says a sign-in is missing, for https and for ssh', () => {
    for (const stderr of [
      "fatal: could not read Username for 'https://host': terminal prompts disabled",
      'git@host: Permission denied (publickey).\nfatal: Could not read from remote repository.',
      'Host key verification failed.',
      'remote: HTTP Basic: Access denied\nfatal: Authentication failed',
    ]) {
      expect(cloneFailure({ stderr }, url), stderr).toMatch(/needs a sign-in/)
    }
  })

  it('names a missing branch, an unreachable host, a missing repository, a missing git and a clone that took too long', () => {
    expect(cloneFailure({ stderr: 'warning: Could not find remote branch nope to clone.\nfatal: Remote branch nope not found in upstream origin' }, url, 'nope')).toBe('The repository has no branch "nope".')
    expect(cloneFailure({ stderr: 'fatal: unable to access: Could not resolve host: host' }, url)).toMatch(/could not reach/)
    for (const stderr of [
      "fatal: unable to access 'https://127.0.0.1:1/shop.git/': Failed to connect to 127.0.0.1 port 1 after 0 ms: Connection refused",
      "fatal: unable to access 'https://127.0.0.1:1/shop.git/': Failed to connect to 127.0.0.1 port 1 after 0 ms: Couldn't connect to server",
      "fatal: unable to access 'https://127.0.0.1:1/shop.git/': Failed to connect to 127.0.0.1 port 1 after 2085 ms: Could not connect to server",
      "fatal: unable to access 'https://10.0.0.251/x.git/': Failed to connect to 10.0.0.251 port 443: No route to host",
      'ssh: connect to host 10.0.0.251 port 22: No route to host\nfatal: Could not read from remote repository.',
      'ssh: connect to host 2001:db8::1 port 22: Network is unreachable\nfatal: Could not read from remote repository.',
    ]) {
      expect(cloneFailure({ stderr }, url), stderr).toBe('This machine could not reach the host of host/a.')
    }
    expect(cloneFailure({ stderr: 'remote: Repository not found.\nfatal: repository not found' }, url)).toMatch(/no repository at/)
    expect(cloneFailure({ code: 'ENOENT' }, url)).toMatch(/git is not installed/)
    expect(cloneFailure({ timedOut: true, killed: true, signal: 'SIGKILL' }, url)).toMatch(/longer than 10 minutes/)
    expect(cloneFailure({ stderr: 'fatal: something else\n' }, url)).toBe('git clone failed: something else')
  })

  it('names the repository, never a token the address carries as its user (#2677)', () => {
    const token = 'https://ghp_SECRET@github.com/me/app.git'
    for (const stderr of ["fatal: could not read Password for 'https://github.com': terminal prompts disabled", 'fatal: Could not resolve host: github.com', 'fatal: repository not found']) {
      const said = cloneFailure({ stderr }, token)
      expect(said, stderr).toContain('github.com/me/app')
      expect(said, stderr).not.toContain('SECRET')
    }
    expect(cloneFailure({ stderr: "fatal: unable to access 'https://ghp_SECRET@github.com/me/app.git/': The requested URL returned error: 500" }, token)).toBe(
      "git clone failed: unable to access 'https://github.com/me/app.git/': The requested URL returned error: 500",
    )
    expect(cloneFailure({ stderr: 'fatal: repository not found' }, 'git@github.com:me/app.git')).toBe('There is no repository at github.com/me/app (or it is private and needs a sign-in).')
  })
})

describe("a clone's failure under a translated git (#982)", () => {
  let root: string
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const german = () => {
    vi.stubEnv('LC_ALL', 'de_DE.UTF-8')
    vi.stubEnv('LANG', 'de_DE.UTF-8')
    vi.stubEnv('LANGUAGE', 'de')
  }

  it('names the missing branch of a clone under a German locale (meaningful only where git is translated)', async () => {
    root = tempRoot('cc-git-locale-')
    const source = namedFolder(root, 'source')
    fixtureGit(source, ['init', '-q'])
    fixtureGit(source, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'one'])
    german()
    const failed = await boundGit(root).run(['clone', '--branch', 'nope', '--', source, namedFolder(root, 'into')]).then(
      () => null,
      (e: unknown) => e,
    )
    expect(failed).not.toBeNull()
    expect(cloneFailure(failed, source, 'nope')).toBe('The repository has no branch "nope".')
  })
})

describe('the branch a new place starts from', () => {
  it('is the default one only when git says the clone has none of those asked for, not when git does not answer (#3579)', async () => {
    const root = tempRoot('cc-place-base-')
    onTestFinished(() => removeTree(root))
    const source = join(root, 'source')
    fixtureGit(root, ['init', '-q', '-b', 'main', source])
    fixtureGit(source, ['commit', '-q', '--allow-empty', '-m', 'one'])
    fixtureGit(source, ['branch', 'release'])
    const clone = join(root, 'clone')
    fixtureGit(root, ['clone', '-q', source, clone])
    const silent = gitSilentOn(/refs\/remotes\/origin\/release/)
    await expect(startBranch(clone, 'centralu/a', ['none', 'release'])).rejects.toThrow(SILENT)
    silent.answersAgain()
    expect(fixtureGit(clone, ['branch', '--format=%(refname:short)']).trim()).toBe('main')
    expect(await startBranch(clone, 'centralu/a', ['none', 'release'])).toMatchObject({ from: 'release' })
    expect(await startBranch(clone, 'centralu/b', ['none', undefined])).toMatchObject({ from: null })
  })
})
