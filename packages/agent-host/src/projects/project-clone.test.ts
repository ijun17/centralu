import { afterEach, describe, expect, it, vi } from 'vitest'
import { fixtureGit, namedFolder, tempRoot } from '../temp-dir.test-helpers.js'
import { runGit } from '../dev-services/git-exec.js'
import { cloneArgs, cloneFailure } from './project-clone.js'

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
    // A host that refuses, as each curl words it: 7.81 (Ubuntu 22.04), 8 (macOS, Ubuntu 24.04), and Git for Windows; then one with no way to it
    for (const stderr of [
      "fatal: unable to access 'https://127.0.0.1:1/shop.git/': Failed to connect to 127.0.0.1 port 1 after 0 ms: Connection refused",
      "fatal: unable to access 'https://127.0.0.1:1/shop.git/': Failed to connect to 127.0.0.1 port 1 after 0 ms: Couldn't connect to server",
      "fatal: unable to access 'https://127.0.0.1:1/shop.git/': Failed to connect to 127.0.0.1 port 1 after 2085 ms: Could not connect to server",
      // A host with no way to it: curl 7.76 (git 2.52, Oracle Linux 9) to an unused address on its subnet, then OpenSSH 9.9p1 there
      // to the same address, and OpenSSH 9.6p1 (Ubuntu 24.04) and Git for Windows' 9.9p1 to an IPv6 address with no route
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
    // An scp address is named the same way
    expect(cloneFailure({ stderr: 'fatal: repository not found' }, 'git@github.com:me/app.git')).toBe('There is no repository at github.com/me/app (or it is private and needs a sign-in).')
  })
})

// #982: what reads a clone's stderr matches English, which `runGit` keeps git to (git-exec-run.test.ts)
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

  /*
   * Fails without the fix only where git is translated and a German locale is installed (Homebrew's git on macOS);
   * CI's runners have neither, and there it passes either way. The guard everywhere is git-exec-run.test.ts's locale test.
   */
  it('names the missing branch of a clone under a German locale (meaningful only where git is translated)', async () => {
    root = tempRoot('cc-git-locale-')
    const source = namedFolder(root, 'source')
    fixtureGit(source, ['init', '-q'])
    fixtureGit(source, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'one'])
    german()
    // `cloneArgs` refuses a local source (`protocol.file.allow=never`); the failure and its reading are the same
    const failed = await runGit(root, ['clone', '--branch', 'nope', '--', source, namedFolder(root, 'into')], { allowRepoPrograms: true }).then(
      () => null,
      (e: unknown) => e,
    )
    expect(failed).not.toBeNull()
    expect(cloneFailure(failed, source, 'nope')).toBe('The repository has no branch "nope".')
  })
})
