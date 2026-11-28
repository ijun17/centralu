import type { Os } from '../../os/port.js'
import { filesUnder, MOVING, moveFile, removeEmptyFolders, type FolderPair, type MoveNotice, type ToolRecords } from '../folder-records.js'

/** Claude Code's folder name for a working folder: every character that is not a letter or digit made '-' (2.1.296) */
export const claudeKey = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')

/** Past this length Claude Code shortens the name with a hash of its own, which is not worked out here */
const CLAUDE_KEY_MAX = 200

/** Claude Code: every file under the old folder's key folder goes to the new one's, copied, checked, then deleted */
export function claudeRecords(os: Os, configDir: string): ToolRecords {
  const join = (...parts: string[]) => os.paths.path.join(...parts)
  const keyDirs = (f: FolderPair) => ({ from: join(configDir, 'projects', claudeKey(f.from)), to: join(configDir, 'projects', claudeKey(f.to)) })
  return {
    name: 'Claude Code',
    plan: async ({ folders }) => {
      const lines: string[] = []
      for (const f of folders) {
        if (claudeKey(f.from).length > CLAUDE_KEY_MAX || claudeKey(f.to).length > CLAUDE_KEY_MAX) {
          return { lines, blocked: `the folder ${f.from} has a name too long to find its conversations by` }
        }
        const dirs = keyDirs(f)
        const files = filesUnder(os, dirs.from)
        if (files.length > 0) lines.push(`${files.length} file(s) from ${dirs.from} to ${dirs.to}`)
      }
      return { lines, blocked: null }
    },
    run: async ({ folders }, notice) => {
      for (const f of folders) {
        const dirs = keyDirs(f)
        for (const rel of filesUnder(os, dirs.from)) {
          if (rel.endsWith(MOVING)) {
            os.files.unlinkSync(join(dirs.from, rel))
            continue
          }
          const moved = moveFile(os, join(dirs.from, rel), join(dirs.to, rel))
          if (moved === 'diverged') notice(divergedNotice(join(dirs.from, rel), join(dirs.to, rel)))
        }
        removeEmptyFolders(os, dirs.from)
      }
    },
  }
}

function divergedNotice(kept: string, beside: string): MoveNotice {
  return {
    body: `Moving the Assistant’s folder, Centralu found two copies of a Claude Code record that differ, so it kept both: ${kept} and ${beside}.`,
    key: `folder-move:diverged:${kept}`,
  }
}

