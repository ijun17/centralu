import { randomUUID } from 'node:crypto'
import { mkdirSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { dataRoot } from '../data-dir.js'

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
 * Where the sessions the Assistant starts work (#853): each in a folder of its own under `<data>/orchestrator-agents` (or `assistant-agents`, `renamedFolder`),
 * never in the Assistant's. A child writes files; written into the Assistant's folder they would
 * reach the session that directs every other one (Codex loads `.agents/skills` from its folder whatever the trust,
 * `codex/launch-config.ts`), and children sharing one folder would write over each other. Removed when its session is
 * deleted for good (`purgeSession`).
 */
export function assistantAgentsRoot(): string {
  return renamedFolder('orchestrator-agents', 'assistant-agents')
}

/** The folders the Assistant's children may be in: under either name of `assistantAgentsRoot` */
const AGENTS_ROOTS = ['orchestrator-agents', 'assistant-agents'] as const

/**
 * A folder of the data root under the Assistant's new name (#2133, docs/plans/assistant-rename.md) when a later build
 * made it, else under its old name. Never makes or renames the new one: until step 4 the old name is the one every
 * build that can open this data knows. A session keeps the folder it started in (`cwdFor`, manager.ts), so this only
 * places sessions made from now on.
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

/** A new, empty folder for one child of the Assistant */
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
 * Whether a session is a child the Assistant started (#853, #2577): no project, started by an Assistant, working in a child's folder
 * of its own. The one answer for its seat (`helper`), what it reads and whom its mail reaches. `cwd` is asked last: it is a store read
 */
export function isAssistantChild(
  s: { projectId?: string | null; askedBy?: string | null; cwd: () => string | null },
  isAssistant: (id: string) => boolean,
): boolean {
  if (s.projectId || !s.askedBy || !isAssistant(s.askedBy)) return false
  const cwd = s.cwd()
  return cwd !== null && isAssistantAgentFolder(cwd)
}
