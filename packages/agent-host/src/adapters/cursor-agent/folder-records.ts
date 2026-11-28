import type { Os } from '../../os/port.js'
import { readJsonObject, under, writeChecked, type FolderPair, type ToolRecords } from '../folder-records.js'

/** Cursor: the folder in each conversation's `meta.json` (`~/.cursor/acp-sessions/<id>/`), which its listing filters by */
export function cursorRecords(os: Os, home: string): ToolRecords {
  const join = (...parts: string[]) => os.paths.path.join(...parts)
  const root = join(home, '.cursor', 'acp-sessions')
  const moves = (prefixes: readonly FolderPair[]) => {
    const out: { file: string; meta: Record<string, unknown>; cwd: string }[] = []
    if (!os.files.existsSync(root)) return out
    for (const id of os.files.readdirSync(root)) {
      const file = join(root, id, 'meta.json')
      const meta = readJsonObject(os, file)
      const cwd = meta?.cwd
      if (meta === null || typeof cwd !== 'string') continue
      for (const p of prefixes) {
        const rest = under(os, p.from, cwd)
        if (rest !== null) out.push({ file, meta, cwd: p.to + rest })
      }
    }
    return out
  }
  return {
    name: 'Cursor',
    plan: async ({ prefixes }) => {
      const n = moves(prefixes).length
      return { lines: n > 0 ? [`${n} conversation folder(s) in ${root}`] : [], blocked: null }
    },
    run: async ({ prefixes }) => {
      for (const m of moves(prefixes)) writeChecked(os, m.file, `${JSON.stringify({ ...m.meta, cwd: m.cwd })}\n`)
    },
  }
}

