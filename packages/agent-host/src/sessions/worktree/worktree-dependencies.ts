import { errorMessage } from '@cc/protocol'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { copyTree, dropEscapingLinks, prepareCopyTarget, resolveExisting } from '../../dev-services/fs.js'
import { isMissingPathError } from '../../dev-services/path-guard.js'
import { removeData } from '../../dev-services/data-folder.js'
import { realOs } from '../../os/real.js'
import { durationText } from '../../timing.js'

const INSTALL_TIMEOUT_MS = 90_000
const COPY_RESERVE_MS = 45_000
const OUTPUT_KEPT_BYTES = 16_384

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

export async function installCommand(worktreeCwd: string): Promise<string | null> {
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

export const NO_TIME_LEFT = "as the worktree's setup had no time left"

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
  if (!trusted) return (await copyWorktreeDependencies(projectCwd, worktreeCwd)) ? [] : [`dependencies: not installed, as the project is not trusted, and none could be copied from it; ${install} installs them`]
  const timeoutMs = Math.min(INSTALL_TIMEOUT_MS, until - COPY_RESERVE_MS - Date.now())
  if (timeoutMs <= 0) {
    const copied = await copyWorktreeDependencies(projectCwd, worktreeCwd)
    return [`dependencies: not installed, ${NO_TIME_LEFT}; ${copied ? "copied the project's node_modules instead" : `${install} installs them`}`]
  }
  const bare = await packagesWithoutModules(worktreeCwd)
  const started = Date.now()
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
  const left: string[] = []
  for (const folder of bare) {
    const modules = join(worktreeCwd, folder, 'node_modules')
    await removeData(modules).catch((err: unknown) => left.push(`${modules} (${errorMessage(err)})`))
  }
  if (left.length) return [`${failed}; what it wrote could not be removed, so nothing was copied: ${left.join(', ')}`]
  return [`${failed}; ${(await copyWorktreeDependencies(projectCwd, worktreeCwd)) ? "copied the project's node_modules instead" : 'none could be copied from the project'}`]
}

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

export async function copyWorktreeDependencies(projectCwd: string, worktreeCwd: string): Promise<boolean> {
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
  for (const dst of copied) {
    const removed = await dropEscapingLinks(worktreeCwd, dst, projectCwd).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return []
      throw err
    })
    for (const gone of removed) {
      console.error(`[worktree] link dropped (points outside the worktree): ${gone}`)
    }
  }
  return copied.length > 0
}
