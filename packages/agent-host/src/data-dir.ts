import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DATA_DIR, DATA_DIR_DEV, DATA_DIR_LEGACY } from '@cc/protocol'
import { HOST_PLATFORM, traitsFor, type Platform } from './os.js'
import { canonicalPath } from './dev-services/path-guard.js'
import { realOs } from './os/real.js'

export function migrateLegacyDataDir(from: string, to: string): boolean {
  if (!existsSync(from) || existsSync(to)) return false
  try {
    realOs().files.renameSync(from, to)
    return true
  } catch {
    return false
  }
}

export function dataRoot(): string {
  return process.env.CC_DATA_DIR || join(homedir(), DATA_DIR)
}

export function worktreesFolder(): string {
  return join(dataRoot(), 'worktrees')
}

export function worktreeRecoveryFolder(): string {
  return join(dataRoot(), 'worktree-recovery')
}

export function assistantHome(): string {
  const dir = renamedFolder('orchestrator', 'assistant')
  mkdirSync(dir, { recursive: true })
  return dir
}

export function assistantAgentsRoot(): string {
  return renamedFolder('orchestrator-agents', 'assistant-agents')
}

const AGENTS_ROOTS = ['orchestrator-agents', 'assistant-agents'] as const

function renamedFolder(oldName: string, newName: string): string {
  const renamed = join(dataRoot(), newName)
  return isFolder(renamed) ? renamed : join(dataRoot(), oldName)
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function newAssistantAgentFolder(): string {
  const dir = join(assistantAgentsRoot(), randomUUID())
  mkdirSync(dir, { recursive: true })
  return dir
}

export function isAssistantAgentFolder(path: string): boolean {
  const p = resolve(path)
  return AGENTS_ROOTS.some((root) => dirname(p) === resolve(dataRoot(), root)) && /^[0-9a-f-]{36}$/.test(basename(p))
}

export function chooseDataDir(
  env: { CC_DATA_DIR?: string; CC_DEV?: string } = process.env,
  home: string = homedir(),
  db?: string,
): { dir: string; legacy: string | null; besideDb?: true } {
  if (env.CC_DATA_DIR) return { dir: env.CC_DATA_DIR, legacy: null }
  if (db) return { dir: dirname(resolve(db)), legacy: null, besideDb: true }
  const isDev = env.CC_DEV === '1'
  return {
    dir: join(home, isDev ? DATA_DIR_DEV : DATA_DIR),
    legacy: join(home, isDev ? DATA_DIR_LEGACY.dev : DATA_DIR_LEGACY.prod),
  }
}

const PRIVATE_FILES = ['store.db', 'store.db-wal', 'store.db-shm', 'host.log', 'host.log.1', 'host-errors.log']

export function keepDataFolderPrivate(dir: string, platform: Platform = HOST_PLATFORM): string[] {
  if (!traitsFor(platform).modesGuardFiles) return []
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const changed: string[] = []
  const uid = process.getuid?.()
  const tighten = (path: string, mode: number) => {
    try {
      const st = lstatSync(path)
      if (st.isSymbolicLink() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o077) === 0) return
      chmodSync(path, mode)
      changed.push(`${path} ${(st.mode & 0o777).toString(8)} -> ${mode.toString(8)}`)
    } catch {}
  }
  tighten(dir, 0o700)
  for (const name of PRIVATE_FILES) tighten(join(dir, name), 0o600)
  return changed
}

export function privateDataFolderFor(dbPath: string, root: string = dataRoot()): string | null {
  if (dbPath === ':memory:') return null
  const folder = canonicalPath(dirname(dbPath))
  return folder === canonicalPath(root) ? folder : null
}
