import { errorMessage } from '@cc/protocol'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { copyTree, dropEscapingLinks, prepareCopyTarget, resolveExisting } from '../../dev-services/fs.js'
import { isMissingPathError } from '../../dev-services/path-guard.js'
import { removeData } from '../../dev-services/data-folder.js'
import { realOs } from '../../os/real.js'
import { durationText } from '../../timing.js'

/**
 * The longest an install may run in a new worktree, within what the worktree's provisioning has left; past this, the copy.
 * A warm store installs this repository in 7 to 8 seconds (measured).
 */
const INSTALL_TIMEOUT_MS = 90_000
/** What an install leaves of the deadline for the copy after it fails: 30 to 40 seconds for this repository on Windows (measured) */
const COPY_RESERVE_MS = 45_000
/** What of an install's output is kept, of stdout and of stderr each: its end, where a failing install says why */
const OUTPUT_KEPT_BYTES = 16_384

/** A package manager by the lockfile it writes, and its install that keeps to that lockfile (installs nothing else) */
const MANAGERS = [
  { name: 'pnpm', lockfiles: ['pnpm-lock.yaml'], install: 'pnpm install --frozen-lockfile' },
  { name: 'npm', lockfiles: ['package-lock.json', 'npm-shrinkwrap.json'], install: 'npm ci' },
  { name: 'yarn', lockfiles: ['yarn.lock'], install: 'yarn install --frozen-lockfile' },
  { name: 'bun', lockfiles: ['bun.lock', 'bun.lockb'], install: 'bun install --frozen-lockfile' },
] as const
const LOCKFILES = MANAGERS.flatMap((m) => m.lockfiles)

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  )

/**
 * The install a worktree's project asks for: the package manager `package.json` names (`packageManager`, as corepack reads it), else
 * the one whose lockfile is there; none without a lockfile, which an install would write. Yarn 2 and later (`.yarnrc.yml`)
 * spells a frozen install `--immutable`. Its install scripts run: a native module (better-sqlite3, node-pty) is built by one,
 * and without it the worktree cannot run its tests.
 */
export async function installCommand(worktreeCwd: string): Promise<string | null> {
  // A manifest that is missing or does not parse names no manager: the lockfile decides
  const named = await readFile(join(worktreeCwd, 'package.json'), 'utf8')
    .then((text) => {
      const manifest: unknown = JSON.parse(text)
      const field = typeof manifest === 'object' && manifest !== null && 'packageManager' in manifest ? manifest.packageManager : null
      return typeof field === 'string' ? field.split('@')[0] : null
    })
    .catch(() => null)
  const present = await Promise.all(MANAGERS.map(async (m) => ((await Promise.all(m.lockfiles.map((f) => exists(join(worktreeCwd, f))))).some(Boolean) ? m : null)))
  const manager = present.find((m) => m?.name === named) ?? present.find((m) => m !== null)
  if (!manager) return null
  return manager.name === 'yarn' && (await exists(join(worktreeCwd, '.yarnrc.yml'))) ? 'yarn install --immutable' : manager.install
}

/**
 * Gives a new worktree its JS dependencies (#2610): the project's own package manager installs them into it, as pnpm checks
 * that `node_modules` is an install of its own made in that folder and refuses to run scripts against a copy. When there is
 * nothing to install with, or it fails or runs out of time, the project's installed tree is copied instead
 * (`copyWorktreeDependencies`). Answers what went wrong, one line each, for the session's setup notice.
 *
 * Only a trusted project installs, as its sessions run its code anyway. An untrusted one gets the copy: `--ignore-scripts`
 * would not keep its code from running in the host's name, since a package manager also loads what the repository names
 * (pnpm's `.pnpmfile.cjs` and config dependencies, yarn's `yarnPath` and plugins, the version `packageManager` asks for).
 */
export async function prepareWorktreeDependencies(
  projectCwd: string,
  worktreeCwd: string,
  { trusted, until }: { trusted: boolean; until: number },
): Promise<string[]> {
  const install = await installCommand(worktreeCwd)
  if (!install) {
    await copyWorktreeDependencies(projectCwd, worktreeCwd)
    return []
  }
  // Said only when the copy did not make up for it: a copy that landed is how an untrusted project's worktree always started
  if (!trusted) return (await copyWorktreeDependencies(projectCwd, worktreeCwd)) ? [] : [`dependencies: not installed, as the project is not trusted, and none could be copied from it; ${install} installs them`]
  const timeoutMs = Math.min(INSTALL_TIMEOUT_MS, until - COPY_RESERVE_MS - Date.now())
  if (timeoutMs <= 0) {
    const copied = await copyWorktreeDependencies(projectCwd, worktreeCwd)
    return [`dependencies: not installed, as the worktree's setup had no time left; ${copied ? "copied the project's node_modules instead" : `${install} installs them`}`]
  }
  const bare = await packagesWithoutModules(worktreeCwd)
  const started = Date.now()
  // pnpm says why it failed on stdout, after its progress: only the end is kept
  let stdout = Buffer.alloc(0)
  const ran = await realOs().processes.runShell(install, {
    cwd: worktreeCwd,
    timeoutMs,
    stderrKeep: { bytes: OUTPUT_KEPT_BYTES, from: 'tail' },
    onStdout: (chunk) => {
      stdout = Buffer.concat([stdout, chunk]).subarray(-OUTPUT_KEPT_BYTES)
    },
  })
  if (ran.code === 0 && !ran.ended) {
    console.error(`[worktree] dependencies: ${install} (${durationText(Date.now() - started)})`)
    return []
  }
  const why = ran.ended ? `it did not finish within ${durationText(timeoutMs)}` : `exit ${String(ran.code ?? ran.signal)}`
  const lastLines = (out: Buffer) => out.toString('utf8').trim().split('\n').slice(-3).join(' / ')
  const tail = [lastLines(stdout), lastLines(ran.stderr)].filter(Boolean).join(' / ').slice(-300)
  const failed = `dependencies: ${install} failed (${why}${tail ? `: ${tail}` : ''})`
  // The copy leaves a `node_modules` that is there alone: what the failed install wrote would otherwise stay, half made
  const left: string[] = []
  for (const folder of bare) {
    const modules = join(worktreeCwd, folder, 'node_modules')
    await removeData(modules).catch((err: unknown) => left.push(`${modules} (${errorMessage(err)})`))
  }
  if (left.length) return [`${failed}; what it wrote could not be removed, so nothing was copied: ${left.join(', ')}`]
  return [`${failed}; ${(await copyWorktreeDependencies(projectCwd, worktreeCwd)) ? "copied the project's node_modules instead" : 'none could be copied from the project'}`]
}

/**
 * The worktree's package folders (its root, and each folder below with a `package.json`) that have no `node_modules` yet.
 * Walks the checkout, not ignored build output in the main repository, and never follows a link.
 */
async function packagesWithoutModules(worktreeCwd: string): Promise<string[]> {
  const found: string[] = []
  const folders = ['']
  while (folders.length) {
    const folder = folders.pop()
    if (folder === undefined) break
    const entries = await readdir(join(worktreeCwd, folder), { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') {
        folders.push(join(folder, entry.name))
      }
    }
    if (folder && !entries.some((e) => e.name === 'package.json' && e.isFile())) continue
    if (!entries.some((e) => e.name === 'node_modules')) found.push(folder)
  }
  return found
}

/** Reuse installed JS dependencies without sharing writable files or running install scripts (#582). Answers whether any landed. */
export async function copyWorktreeDependencies(projectCwd: string, worktreeCwd: string): Promise<boolean> {
  // A child may fork from another branch: only reuse dependencies for the same lockfiles.
  let locked = false
  for (const name of LOCKFILES) {
    const target = await lstat(join(worktreeCwd, name)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null
      throw err
    })
    if (!target) continue
    const [source, destination] = await Promise.all([
      resolveExisting(projectCwd, name),
      resolveExisting(worktreeCwd, name),
    ])
    const [before, after] = await Promise.all([readFile(source), readFile(destination)])
    if (!before.equals(after)) return false
    locked = true
  }
  if (!locked) return false

  const copied: string[] = []
  for (const folder of await packagesWithoutModules(worktreeCwd)) {
    const rel = join(folder, 'node_modules')
    try {
      const src = await resolveExisting(projectCwd, rel)
      if (!(await lstat(src)).isDirectory()) continue
      // Workspace manifests may differ even when a branch forgot to update its lockfile.
      const manifest = join(folder, 'package.json')
      const [source, target] = await Promise.all([
        resolveExisting(projectCwd, manifest).then((p) => readFile(p)),
        resolveExisting(worktreeCwd, manifest).then((p) => readFile(p)),
      ])
      if (!source.equals(target)) continue
      const dst = await prepareCopyTarget(worktreeCwd, rel)
      copied.push(dst)
      await copyTree(src, dst, { links: { from: projectCwd, to: worktreeCwd } })
    } catch (err) {
      if (!isMissingPathError(err)) console.error(`[worktree] dependencies skipped: ${rel} — ${errorMessage(err)}`)
    }
  }
  // pnpm workspace links can point to a sibling package's node_modules: check after all copies land.
  for (const dst of copied) {
    const removed = await dropEscapingLinks(worktreeCwd, dst, projectCwd).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return [] // A copy may have failed before creating its destination.
      throw err
    })
    for (const gone of removed) {
      console.error(`[worktree] link dropped (points outside the worktree): ${gone}`)
    }
  }
  return copied.length > 0
}
