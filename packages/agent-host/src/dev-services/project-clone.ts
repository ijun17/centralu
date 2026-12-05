import { durationText } from '../timing.js'
import { execFailure } from './exec-error.js'
import { runGit } from './git-exec.js'
import { projectRefusal } from './project-refusals.js'

/**
 * Cloning a repository (#515) into a new project's folder `makeProjectFolder` made empty, from an address that passed
 * `gitSourceError`.
 *
 * It runs on the machine the project lives on, with **that machine's git and its own saved sign-ins** (a credential
 * helper, an ssh key or agent), and never asks for one: there is nobody at a terminal to answer, and a dialog popping
 * up on a remote Windows desktop would hang the call.
 *
 * The repository's own programs cannot run during a clone: it has no configuration or hooks yet, so this runs git as
 * plain git does (`allowRepoPrograms`), with the person's own configuration (an LFS filter, for one).
 */

/** How long a clone may take before it is stopped and its folder removed */
const CLONE_TIMEOUT_MS = 10 * 60_000

/**
 * The settings that keep a clone from asking anyone anything:
 *
 *   GIT_TERMINAL_PROMPT=0         git does not ask for a user name or password on a terminal
 *   GIT_ASKPASS, SSH_ASKPASS ''   no helper program is asked either (git skips an empty one)
 *   SSH_ASKPASS_REQUIRE=never     nor does ssh
 *   GCM_INTERACTIVE=never         Git Credential Manager (Windows' default helper) uses what it has saved, no window
 *   GIT_SSH_COMMAND               `ssh -o BatchMode=yes`, unless the person set their own ssh command (`GIT_SSH_COMMAND`,
 *                                 `GIT_SSH` or `core.sshCommand`): then theirs, as they set it
 */
export function cloneEnv(env: NodeJS.ProcessEnv = process.env, ownSshCommand = false): Record<string, string> {
  const out: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
  }
  if (!env.GIT_SSH_COMMAND && !env.GIT_SSH && !ownSshCommand) out.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'
  return out
}

/**
 * No `--recurse-submodules`: their addresses are the repository's to choose, past the one the person approved. `ext::`
 * and `file://` are refused for the same reason (by the address rule, and again here, which also covers a redirect).
 */
export function cloneArgs(url: string, into: string, branch?: string): string[] {
  return [
    '-c', 'protocol.ext.allow=never',
    '-c', 'protocol.file.allow=never',
    'clone',
    ...(branch ? ['--branch', branch] : []),
    '--',
    url,
    into,
  ]
}

/** Why a clone failed, as a word, with git's last line (`cause`) */
type CloneProblem = { why: 'no_git' | 'timeout' | 'sign_in' | 'no_branch' | 'unreachable' | 'no_repository' | 'git'; cause: string }

function cloneProblem(e: unknown, branch?: string): CloneProblem {
  const err = execFailure(e)
  const stderr = err.stderr ?? err.message ?? ''
  const cause = (stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? '').replace(/^fatal:\s*/, '')
  if (err.code === 'ENOENT') return { why: 'no_git', cause }
  // `runGit` says so; the tree it ended went with SIGKILL, so a signal alone does not tell a timeout
  if (err.timedOut) return { why: 'timeout', cause }
  if (/terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \(|Host key verification failed|HTTP Basic: Access denied|returned error: 40[13]/i.test(stderr)) {
    return { why: 'sign_in', cause }
  }
  if (branch && /Remote branch .* not found|couldn't find remote ref/i.test(stderr)) return { why: 'no_branch', cause }
  if (/Could not resolve host|Could not resolve hostname|Name or service not known|Connection refused|timed out/i.test(stderr)) return { why: 'unreachable', cause }
  if (/not found|does not appear to be a git repository|returned error: 404/i.test(stderr)) return { why: 'no_repository', cause }
  return { why: 'git', cause }
}

/** A failed clone, said for the person in one sentence */
export function cloneFailure(e: unknown, url: string, branch?: string): string {
  const { why, cause } = cloneProblem(e, branch)
  switch (why) {
    case 'no_git':
      return 'git is not installed on this machine, so nothing can be cloned.'
    case 'timeout':
      return `The clone took longer than ${durationText(CLONE_TIMEOUT_MS)} and was stopped; nothing was kept.`
    case 'sign_in':
      return `${url} needs a sign-in this machine does not have saved — sign in to it on that machine (or use an address it can reach), then try again.`
    case 'no_branch':
      return `The repository has no branch "${branch}".`
    case 'unreachable':
      return `This machine could not reach the host of ${url}.`
    case 'no_repository':
      return `There is no repository at ${url} (or it is private and needs a sign-in).`
    case 'git':
      return `git clone failed${cause ? `: ${cause}` : '.'}`
  }
}

/** Clones `url` into the empty folder `into`; rejects with `cloneFailure`'s sentence and the fact */
export async function cloneInto(url: string, into: string, cwd: string, branch?: string): Promise<void> {
  // The person's own `core.sshCommand` wins over our BatchMode one (GIT_SSH_COMMAND would outrank it)
  const own = (await runGit(cwd, ['config', '--get', 'core.sshCommand'], { allowRepoPrograms: true }).catch(() => '')).trim() !== ''
  try {
    await runGit(cwd, cloneArgs(url, into, branch), { allowRepoPrograms: true, timeout: CLONE_TIMEOUT_MS, env: cloneEnv(process.env, own) })
  } catch (e) {
    throw projectRefusal(cloneFailure(e, url, branch), { reason: 'clone_failed', git: url, ...cloneProblem(e, branch) })
  }
}
