import { gitRemoteKey } from '@cc/protocol'
import { durationText } from '../timing.js'
import { execFailure } from '../dev-services/exec-error.js'
import { cloneEnv, runGit } from '../dev-services/git-exec.js'
import { rpcError } from '../kernel/rpc-error.js'

/**
 * Cloning a repository (#515) into a new project's folder `makeProjectFolder` made empty, from an address that passed
 * `gitSourceError`.
 *
 * It runs on the machine the project lives on, with **that machine's git and its own saved sign-ins** (a credential
 * helper, an ssh key or agent), and never asks for one: there is nobody at a terminal to answer, and a dialog popping
 * up on a remote Windows desktop would hang the call.
 *
 * It runs git as plain git does (`allowRepoPrograms`): the repository has no configuration or hooks of its own yet.
 */

/** How long a clone may take before it is stopped and its folder removed */
const CLONE_TIMEOUT_MS = 10 * 60_000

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

/** The repository `url` names, as a sentence or a log line may show it: an address can carry a token in its user part */
export const shownRepository = (url: string): string => gitRemoteKey(url) ?? url

/** A failed clone, said for the person (and the model) in one sentence */
export function cloneFailure(e: unknown, url: string, branch?: string): string {
  const shown = shownRepository(url)
  const err = execFailure(e)
  if (err.code === 'ENOENT') return 'git is not installed on this machine, so nothing can be cloned.'
  // `runGit` says so; the tree it ended went with SIGKILL, so a signal alone does not tell a timeout
  if (err.timedOut) return `The clone took longer than ${durationText(CLONE_TIMEOUT_MS)} and was stopped; nothing was kept.`
  const stderr = err.stderr ?? err.message ?? ''
  if (/terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \(|Host key verification failed|HTTP Basic: Access denied|returned error: 40[13]/i.test(stderr)) {
    return `${shown} needs a sign-in this machine does not have saved — sign in to it on that machine (or use an address it can reach), then try again.`
  }
  if (branch && /Remote branch .* not found|couldn't find remote ref/i.test(stderr)) return `The repository has no branch "${branch}".`
  // A refused connect is "Connection refused" from curl 7 and "Couldn't connect to server" from curl 8 ("Could not" on Windows);
  // a host with no way to it is "No route to host" or "Network is unreachable", from curl 7 and from ssh
  if (/Could not resolve host|Could not resolve hostname|Name or service not known|Connection refused|Could(?:n't| not) connect to server|No route to host|Network is unreachable|timed out/i.test(stderr)) {
    return `This machine could not reach the host of ${shown}.`
  }
  if (/not found|does not appear to be a git repository|returned error: 404/i.test(stderr)) {
    return `There is no repository at ${shown} (or it is private and needs a sign-in).`
  }
  const last = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop()
  // git's own line can quote the address, user part included
  return `git clone failed${last ? `: ${last.replace(/^fatal:\s*/, '').replace(/(:\/\/)[^/@\s]+@/g, '$1')}` : '.'}`
}

/** Clones `url` into the empty folder `into`; rejects with `cloneFailure`'s sentence */
export async function cloneInto(url: string, into: string, cwd: string, branch?: string): Promise<void> {
  // The person's own `core.sshCommand` wins over our BatchMode one (GIT_SSH_COMMAND would outrank it). A read as before trust: `cwd` may sit inside another repository
  const own = (await runGit(cwd, ['config', '--get', 'core.sshCommand']).catch(() => '')).trim() !== ''
  try {
    await runGit(cwd, cloneArgs(url, into, branch), { allowRepoPrograms: true, timeout: CLONE_TIMEOUT_MS, env: cloneEnv(process.env, own) })
  } catch (e) {
    throw rpcError(cloneFailure(e, url, branch))
  }
}
