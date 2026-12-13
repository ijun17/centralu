import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

export type SandboxGit = (cwd: string, args: string[], opts: { timeout: number }) => Promise<string>

export async function sandboxConfig(cwd: string, readConfig: () => Promise<Record<string, unknown>>, git: SandboxGit): Promise<Record<string, unknown>> {
  const roots: string[] = []
  try {
    const stdout = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], { timeout: 5000 })
    const [gitDir, commonDir] = stdout.trim().split(/\r?\n/)
    if (gitDir && commonDir) {
      const gitPath = await realpath(resolve(cwd, gitDir))
      const commonPath = await realpath(resolve(cwd, commonDir))
      if (gitPath !== commonPath) roots.push(commonPath)
    }
  } catch {}
  if (roots.length) {
    const config = await readConfig()
    const workspace = config.sandbox_workspace_write as { writable_roots?: unknown } | undefined
    if (Array.isArray(workspace?.writable_roots)) {
      roots.push(...workspace.writable_roots.filter((p): p is string => typeof p === 'string'))
    }
  }
  return roots.length ? { 'sandbox_workspace_write.writable_roots': [...new Set(roots)] } : {}
}
