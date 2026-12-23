import type { SavedCommand } from '@cc/protocol/client'
import type { ChatItem } from '../../store/store.js'

const SUGGESTIONS = 3

const LOOKS_AROUND = new Set([
  'awk',
  'cat',
  'cd',
  'echo',
  'file',
  'find',
  'git',
  'grep',
  'head',
  'less',
  'ls',
  'nl',
  'pwd',
  'rg',
  'sed',
  'sort',
  'stat',
  'tail',
  'tree',
  'wc',
  'which',
])

const SHELL_WRAP = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/

export function agentCommands(items: readonly ChatItem[], saved: readonly SavedCommand[]): string[] {
  const have = new Set(saved.map((c) => c.command))
  const seen = new Map<string, { count: number; last: number }>()
  items.forEach((it, at) => {
    if (it.kind !== 'tool' || it.tool !== 'Bash') return
    const command = (SHELL_WRAP.exec(it.title.trim())?.[2] ?? it.title).trim()
    if (!command || command.length > 100 || command.includes('\n') || have.has(command)) return
    if (LOOKS_AROUND.has(command.split(/\s+/)[0] ?? '')) return
    const was = seen.get(command)
    seen.set(command, { count: (was?.count ?? 0) + 1, last: at })
  })
  return [...seen.entries()]
    .sort(([, a], [, b]) => b.count - a.count || b.last - a.last)
    .slice(0, SUGGESTIONS)
    .map(([command]) => command)
}
