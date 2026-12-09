import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cloneEnv, runGit } from './git-exec.js'
import { __forgetPrograms } from '../tool-launch.js'

// That no other file starts git itself is the lint rule `guard/git-start` (tooling/eslint-guards.js, #1606)

/**
 * A git that exits before reading what it was given (lessons HO14): the write lands on a closed
 * pipe, and a stream 'error' nobody listens to is an uncaught exception that ends the host and
 * every session. The input is several times a pipe's buffer, so the write is still going when git
 * has already said `fatal: not a git repository` and gone.
 */
describe('input to a git that does not read it', () => {
  it.each([false, true])('fails only the call: EPIPE on its stdin never escapes (file output: %s)', async (fileOutput) => {
    const notARepo = mkdtempSync(join(tmpdir(), 'cc-git-epipe-'))
    const uncaught: unknown[] = []
    const onUncaught = (e: unknown) => void uncaught.push(e)
    process.on('uncaughtException', onUncaught)
    try {
      await expect(runGit(notARepo, ['commit', '-F', '-'], { input: 'x'.repeat(8 * 1024 * 1024), ...(fileOutput ? { outputFile: join(notARepo, 'output') } : {}) })).rejects.toThrow()
      await new Promise((r) => setTimeout(r, 100))
      expect(uncaught.map((e) => (e as NodeJS.ErrnoException).code)).toEqual([])
      if (fileOutput) expect(readFileSync(join(notARepo, 'output'), 'utf8')).toBe('')
    } finally {
      process.off('uncaughtException', onUncaught)
      rmSync(notARepo, { recursive: true, force: true })
    }
  })
})

describe('git output written directly to a file', () => {
  it('does not impose the stdout buffer limit on repository listings', async () => {
    const repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-git-output-')))
    try {
      await runGit(repo, ['init', '-q'])
      const outputFile = join(repo, 'output')
      // rev-parse has deterministic output larger than this deliberately tiny buffer.
      await expect(runGit(repo, ['rev-parse', '--absolute-git-dir'], { maxBuffer: 1, outputFile })).resolves.toBe('')
      const actual = realpathSync.native(readFileSync(outputFile, 'utf8').trim()).replaceAll('\\', '/')
      const expected = realpathSync.native(join(repo, '.git')).replaceAll('\\', '/')
      expect(actual).toBe(expected)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

/*
 * #838: with git not on PATH at all, the bare name was spawned, and Windows looks a bare name up in the child's working
 * folder first: every git call runs in the project, so a git.exe committed to it ran on the first status read, before
 * any trust. The planted one here is Node, which refuses git's arguments: had it run, the call would have failed with
 * Node's own complaint instead of git being missing.
 */
describe.skipIf(process.platform !== 'win32')('git that is not installed', () => {
  let root = ''
  afterEach(async () => {
    vi.unstubAllEnvs()
    __forgetPrograms()
  })

  it('is reported missing, and the git.exe in the project never runs', async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-git-none-')))
    const bin = join(root, 'bin')
    const project = join(root, 'project')
    mkdirSync(bin)
    mkdirSync(project)
    try {
      linkSync(process.execPath, join(project, 'git.exe'))
    } catch {
      copyFileSync(process.execPath, join(project, 'git.exe'))
    }
    vi.stubEnv('PATH', bin)
    // Windows' default, which some shells (agent CLIs among them) turn off: the working directory is looked in first
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', undefined)
    __forgetPrograms()
    await expect(runGit(project, ['status'])).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

/**
 * The parts of a clone (#515) that a local test server cannot show: a clone run with no terminal fails the same with or
 * without the prompt settings, so what keeps it from asking, on a machine where something could answer, is pinned
 * here. The end-to-end clone is `sessions/clone-project.test.ts`.
 */
describe('a clone asks nobody', () => {
  it('turns off git\'s prompt, every askpass helper and Git Credential Manager\'s window, and ssh\'s questions', () => {
    expect(cloneEnv({})).toEqual({
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      SSH_ASKPASS_REQUIRE: 'never',
      GCM_INTERACTIVE: 'never',
      GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
    })
  })

  it("leaves the person's own ssh command alone", () => {
    expect(cloneEnv({ GIT_SSH_COMMAND: 'ssh -i ~/.ssh/work' })).not.toHaveProperty('GIT_SSH_COMMAND')
    expect(cloneEnv({ GIT_SSH: 'plink' })).not.toHaveProperty('GIT_SSH_COMMAND')
    expect(cloneEnv({}, true)).not.toHaveProperty('GIT_SSH_COMMAND')
  })
})
