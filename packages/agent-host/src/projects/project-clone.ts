import { gitRemoteKey } from '@cc/protocol'
import { durationText } from '../timing.js'
import { execFailure } from '../dev-services/exec-error.js'
import { gitRevParse } from '../dev-services/git.js'
import { boundGit, cloneEnv, gitOutsideRepositories, type GitIn } from '../dev-services/git-exec.js'
import { rpcError } from '../kernel/rpc-error.js'

const CLONE_TIMEOUT_MS = 10 * 60_000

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

export const shownRepository = (url: string): string => gitRemoteKey(url) ?? url

export function cloneFailure(e: unknown, url: string, branch?: string): string {
  const shown = shownRepository(url)
  const err = execFailure(e)
  if (err.code === 'ENOENT') return 'git is not installed on this machine, so nothing can be cloned.'
  if (err.timedOut) return `The clone took longer than ${durationText(CLONE_TIMEOUT_MS)} and was stopped; nothing was kept.`
  const stderr = err.stderr ?? err.message ?? ''
  if (/terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \(|Host key verification failed|HTTP Basic: Access denied|returned error: 40[13]/i.test(stderr)) {
    return `${shown} needs a sign-in this machine does not have saved — sign in to it on that machine (or use an address it can reach), then try again.`
  }
  if (branch && /Remote branch .* not found|couldn't find remote ref/i.test(stderr)) return `The repository has no branch "${branch}".`
  if (/Could not resolve host|Could not resolve hostname|Name or service not known|Connection refused|Could(?:n't| not) connect to server|No route to host|Network is unreachable|timed out/i.test(stderr)) {
    return `This machine could not reach the host of ${shown}.`
  }
  if (/not found|does not appear to be a git repository|returned error: 404/i.test(stderr)) {
    return `There is no repository at ${shown} (or it is private and needs a sign-in).`
  }
  const last = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop()
  return `git clone failed${last ? `: ${last.replace(/^fatal:\s*/, '').replace(/(:\/\/)[^/@\s]+@/g, '$1')}` : '.'}`
}

async function onOrigin(clone: GitIn, branches: readonly (string | undefined)[]): Promise<string | null> {
  for (const name of branches) {
    const branch = name?.replace(/^origin\//, '')
    if (branch && (await gitRevParse(clone, `refs/remotes/origin/${branch}`))) return branch
  }
  return null
}

export async function startBranch(cloned: string, branch: string, bases: readonly (string | undefined)[]): Promise<{ from: string | null; checkedOut: string; forkedAt: string; base: string }> {
  const clone = boundGit(cloned)
  const read = async (...args: string[]) => (await clone.run(['rev-parse', ...args])).trim()
  const checkedOut = (await read('--symbolic-full-name', 'HEAD')).replace(/^refs\/heads\//, '')
  const from = await onOrigin(clone, bases)
  await clone.run(['switch', '--no-track', '--create', branch, ...(from ? [`refs/remotes/origin/${from}`] : [])], { timeout: CLONE_TIMEOUT_MS })
  return { from, checkedOut, forkedAt: await read('HEAD'), base: `${from ?? checkedOut} at ${await read('--short', 'HEAD')}` }
}

export async function cloneInto(url: string, into: string, cwd: string, branch?: string): Promise<void> {
  const own = (await gitOutsideRepositories(['config', '--get', 'core.sshCommand']).catch(() => '')).trim() !== ''
  try {
    await boundGit(cwd).run(cloneArgs(url, into, branch), { timeout: CLONE_TIMEOUT_MS, env: cloneEnv(process.env, own) })
  } catch (e) {
    throw rpcError(cloneFailure(e, url, branch))
  }
}
