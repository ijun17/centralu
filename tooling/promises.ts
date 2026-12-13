import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CODE = /\.(rs|yml|yaml)$/
const SKIP = /(^|\/)(recordings|generated|node_modules)\//

const MARKER = /\b(?:TODO|FIXME)\b/
const LATER = new RegExp(
  [
    String.raw`\b(?:a|the|one) (?:later|future|next) release(?: may| will)? (?:adds?|removes?|drops?|sends?|switch(?:es)?|moves?|renames?|reads?|writes?)\b`,
    String.raw`\b(?:in|with|by) (?:a|the) (?:later|future|next) (?:release|pull request)\b`,
    String.raw`\bnot (?:built|supported|provided|implemented|wired|handled) yet\b`,
    String.raw`\byet to be (?:built|added|done|implemented)\b`,
  ].join('|'),
  'i',
)
const CARRIED = /#\d+|\bdropped:/i
const END = /(?<!\b(?:e\.g|i\.e|etc|vs))[.!?]\s/g

const words = (t: string) => t.replace(/"[^"]*"|`[^`]*`/g, '""').trim()

function commentOf(line: string, yaml: boolean): { text: string; starts: boolean } | null {
  const own = yaml ? /^\s*#(.*)$/.exec(line) : /^\s*(\/\/|\/\*+|\*(?!\/))(.*)$/.exec(line)
  const after = own || yaml ? null : /\s\/\/(.*)$/.exec(line)
  const text = own ? (yaml ? own[1] : own[2]) : after?.[1]
  if (text === undefined) return null
  return { text: words(text), starts: !!after || (!yaml && !!own?.[1]?.startsWith('/*')) }
}

export function unownedPromises(path: string, text: string): string[] {
  const yaml = /\.ya?ml$/.test(path)
  const found: string[] = []
  let block: { at: number; text: string }[] = []
  const close = () => {
    let joined = ''
    const starts = block.map((l) => {
      const at = joined.length
      joined += `${l.text} `
      return at
    })
    block.forEach((l, k) => {
      const m = MARKER.exec(l.text) ?? LATER.exec(l.text)
      if (!m) return
      const at = (starts[k] ?? 0) + m.index
      const from = Math.max(0, ...[...joined.slice(0, at).matchAll(END)].map((x) => x.index + 2))
      const end = joined.slice(at).search(new RegExp(END.source))
      if (!CARRIED.test(joined.slice(from, end < 0 ? joined.length : at + end + 1))) found.push(`${l.at + 1}: ${m[0]}`)
    })
    block = []
  }
  let open = false
  text.split('\n').forEach((line, i) => {
    const comment = open && !/^\s*\*/.test(line) ? { text: words(line.replace(/\*\/.*$/, '')), starts: false } : commentOf(line, yaml)
    if (!yaml) open = /^\s*\/\*/.test(line) ? !/\*\//.test(line) : open && !/\*\//.test(line)
    if (comment === null || comment.starts) close()
    if (comment !== null) block.push({ at: i, text: comment.text })
    if (comment !== null && comment.starts && !/^\s*\/\*/.test(line)) close()
  })
  close()
  return found
}

export function scanRepository(root: string): string[] {
  const own = new Set(['tooling/promises.ts', 'tooling/promises.test.ts'])
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 1 << 26 })
    .toString('utf8')
    .split('\0')
    .filter((f) => CODE.test(f) && !SKIP.test(f) && !own.has(f))
  return files.flatMap((f) => unownedPromises(f, readFileSync(join(root, f), 'utf8')).map((what) => `${f}:${what}`))
}
