import { parseUpdateResume, type CutTurn, type UpdateResumeFolder } from './update-resume.js'

export function memoryUpdateFolder(): UpdateResumeFolder & {
  readonly files: Map<string, string>
  turns(): CutTurn[] | null
  ids(): string[] | null
} {
  const files = new Map<string, string>()
  let made = 0
  const parsed = () => [...files.values()].flatMap((t) => { const p = parseUpdateResume(t); return typeof p === 'object' ? [p] : [] })
  const turns = () => (files.size ? parsed().flatMap((p) => p.turns) : null)
  return {
    files,
    names: () => [...files.keys()],
    read: (name) => files.get(name) ?? null,
    add: (text) => {
      files.set(`update-resume.${String(++made).padStart(8, '0')}.json`, text)
    },
    replace: (name, text) => {
      files.set(name, text)
    },
    remove: (name) => {
      files.delete(name)
    },
    turns,
    ids: () => {
      return files.size ? [...new Set(parsed().flatMap((p) => [...p.turns, ...p.stopped]).map((x) => x.id))] : null
    },
  }
}
