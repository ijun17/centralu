import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { DATA_DIR, DATA_DIR_DEV, DATA_DIR_LEGACY } from '@cc/protocol'
import { HOST_PLATFORM, traitsFor, type Platform } from './os.js'
import { canonicalPath } from './dev-services/path-guard.js'
import { realOs } from './os/real.js'

/**
 * Moves the pre-rename data folder to its new name (`~/.control-center` → `~/.centralu`). (legacy-name)
 *
 * **Call exactly once, before opening the DB.** Moving it after opening leaves the open file
 * handle out of sync with the path.
 *
 * This is a `rename`, not a copy — on the same filesystem it completes instantly, and **there is
 * no state where it gets interrupted halfway and leaves half of it behind.** This property matters
 * because a real-world DB of 24MB comes with a folder that also carries WAL and SHM files. A copy
 * would create a state of "a conversation history moved only halfway."
 *
 * @returns true if it actually moved something
 */
export function migrateLegacyDataDir(from: string, to: string): boolean {
  /*
   * **Leave both alone if both exist.**
   *
   * The new folder already existing means either the move already happened or this is a fresh
   * start. Merging the two is not ours to decide — we do not know which conversation history is
   * the real one. The old folder is left in place so the user can go look at it directly.
   */
  if (!existsSync(from) || existsSync(to)) return false
  try {
    realOs().files.renameSync(from, to)
    return true
  } catch {
    // Even if the move fails, the app still has to start — it starts empty with the new folder,
    // and the old one is left behind undamaged.
    // (This happens when they are on different filesystems, or there is no permission. Better than
    // dying silently.)
    return false
  }
}

/**
 * The root of the data folder — attachments, the Assistant home, and worktrees all live under
 * this.
 *
 * **Why it can be overridden by an environment variable:** otherwise tests would write into the
 * user's real home. We actually hit this — a single `pnpm verify` created
 * `~/.centralu/orchestrator`, and that empty folder then tripped the "leave it alone if the new
 * folder already exists" safeguard, **blocking the move of the real data.** Being blocked silently
 * is the worse failure.
 *
 * At startup, the host pins this value as its own data folder (dev and prod diverge here).
 */
export function dataRoot(): string {
  return process.env.CC_DATA_DIR || join(homedir(), DATA_DIR)
}

/**
 * The folder session worktrees are made in (`<root>/<project id>/<session id>`): `worktrees` in the data folder, so dev
 * and the packaged app never touch each other's, and a host or test given `CC_DATA_DIR` never makes one in the real
 * `~/.centralu`. In the data folder, not beside the store: a `--db` named outside a `CC_DATA_DIR` moves the store and what
 * the host keeps beside it (docs/agent-host/delegation/child-workspace.md "Where worktrees are, and what a start sweeps" lists
 * them), and a worktree stays beside its recovery snapshots (`worktreeRecoveryFolder`), which a restore by hand reads together.
 */
export function worktreesFolder(): string {
  return join(dataRoot(), 'worktrees')
}

/** The folder of each archived session's worktree snapshots (`<root>/<session id>`), in the data folder as `worktreesFolder` is */
export function worktreeRecoveryFolder(): string {
  return join(dataRoot(), 'worktree-recovery')
}

/**
 * The Assistant's working directory. **It is not placed inside a project:** it would touch the same files as that project's
 * sessions, manufacturing the concurrent-session conflict FR-2 warns about. And it is **empty**, and nothing is read from it
 * (settingSources: []): a worker session has permission only in its own project but can still write files, and if that session
 * (or content in a repository it read) wrote an instruction into this folder, the Assistant, which **can instruct every
 * session**, would read it as its own: a path from low privilege up to high. The role is injected directly as its system prompt
 * when the session is spawned, so it never goes through a file and nobody can rewrite it along the way.
 */
export function assistantHome(): string {
  const dir = renamedFolder('orchestrator', 'assistant')
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * Where the sessions the Assistant starts work (#853): each in a folder of its own under `<data>/orchestrator-agents`
 * (`renamedFolder`), never in the Assistant's: what a child writes there would reach the session that directs every other one
 * (Codex loads `.agents/skills` from its folder whatever the trust, `codex/launch-config.ts`). Removed with `purgeSession`.
 */
export function assistantAgentsRoot(): string {
  return renamedFolder('orchestrator-agents', 'assistant-agents')
}

const AGENTS_ROOTS = ['orchestrator-agents', 'assistant-agents'] as const

/**
 * A folder of the data root under the Assistant's new name when a later build made it, else under its old name, which every
 * build that can open this data knows (#2133, docs/plans/assistant-rename.md). Never makes or renames the new one.
 */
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

/** Whether `path` is one child's folder (directly under the root, never the root itself) */
export function isAssistantAgentFolder(path: string): boolean {
  const p = resolve(path)
  return AGENTS_ROOTS.some((root) => dirname(p) === resolve(dataRoot(), root)) && /^[0-9a-f-]{36}$/.test(basename(p))
}

/**
 * Which folder this host keeps its data in (#973), and which legacy folder (if any) is moved into it first.
 *
 * One rule: `CC_DATA_DIR` when it is set, else the folder of the store file `db` (`--db`) when one is named, else
 * `~/.centralu` (`~/.centralu-dev` when `CC_DEV=1`). A `--db` alone thus keeps attachments, the Assistant home and
 * worktrees beside its store, never in the real data folder (#2734). The legacy folder is moved only into the default
 * folder: a folder the person or a test chose is theirs, and moving the real `~/.control-center` into a temporary
 * folder would take the conversations out of the home folder. (legacy-name) `besideDb`: the folder is the store's, which
 * the person or a test named, so its modes are left as they are (`privateDataFolderFor`).
 */
export function chooseDataDir(
  env: { CC_DATA_DIR?: string; CC_DEV?: string } = process.env,
  home: string = homedir(),
  db?: string,
): { dir: string; legacy: string | null; besideDb?: true } {
  if (env.CC_DATA_DIR) return { dir: env.CC_DATA_DIR, legacy: null }
  if (db) return { dir: dirname(resolve(db)), legacy: null, besideDb: true }
  // Packaged when run from the bundled output, dev when run from source (the supervisor tells this)
  const isDev = env.CC_DEV === '1'
  return {
    dir: join(home, isDev ? DATA_DIR_DEV : DATA_DIR),
    legacy: join(home, isDev ? DATA_DIR_LEGACY.dev : DATA_DIR_LEGACY.prod),
  }
}

/** The files directly in the data folder that hold conversations, tokens or their traces: the store and the host's logs */
const PRIVATE_FILES = ['store.db', 'store.db-wal', 'store.db-shm', 'host.log', 'host.log.1', 'host-errors.log']

/**
 * Makes the data folder readable by its owner only (#838): the folder 0700, the store and the logs in it 0600.
 *
 * It was 0755 with `store.db` and `host.log` 0644, so on a machine with other accounts any of them could read every
 * conversation, the remembered consents and what the log says. The folder's own mode is what protects the rest: a
 * file a build writes later with the default mode (an older one serving during a swap, SQLite's WAL, an app's data)
 * is still behind a folder only its owner can enter. The files named are tightened too, for a copy of the folder
 * made elsewhere.
 *
 * Not `umask(0o077)`: the host's umask is every agent's and every terminal's, and the files they write in the
 * person's projects must keep the person's own modes. Only what is the owner's and not a link is changed, and only
 * on POSIX: Windows keeps the profile folder's ACL, which is already per user.
 * @returns what was changed, for one log line
 */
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
    } catch {
      // Not there, or not ours to change: the host still starts
    }
  }
  tighten(dir, 0o700)
  for (const name of PRIVATE_FILES) tighten(join(dir, name), 0o600)
  return changed
}

/**
 * The data folder to make private for a store at `dbPath` (#838), as its real path, or null when the store is not in
 * the data folder (a `--db` elsewhere: a test's temp folder, a folder of the person's). Compared as real paths, so a
 * trailing slash in `CC_DATA_DIR`, or a data folder reached through a link, still counts as the data folder, and the
 * modes are set on the folder itself rather than skipped on the link.
 */
export function privateDataFolderFor(dbPath: string, root: string = dataRoot()): string | null {
  if (dbPath === ':memory:') return null
  const folder = canonicalPath(dirname(dbPath))
  return folder === canonicalPath(root) ? folder : null
}
