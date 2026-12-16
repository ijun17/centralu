import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Parser } from 'yaml'
import { isMain } from '../scripts/is-main.mjs'

export type Span = { from: number; to: number }
type Kind = 'rust' | 'css' | 'shell' | 'yaml'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const KINDS: [RegExp, Kind][] = [
  [/\.rs$/, 'rust'],
  [/\.css$/, 'css'],
  [/\.(sh|bash)$/, 'shell'],
  [/\.ya?ml$/, 'yaml'],
]
const SKIP = /(^|\/)(recordings|generated|node_modules)\/|(^|\/)pnpm-lock\.yaml$/
const IDENT = /[A-Za-z0-9_]/

export const kindOf = (path: string): Kind | null => KINDS.find(([re]) => re.test(path))?.[1] ?? null

const endOfLine = (t: string, at: number) => {
  const i = t.indexOf('\n', at)
  return i < 0 ? t.length : i
}

function quoted(t: string, at: number, close: string, escapes: boolean): number {
  let j = at + 1
  while (j < t.length && t[j] !== close) j += escapes && t[j] === '\\' ? 2 : 1
  return Math.min(j + 1, t.length)
}

function rustRawString(t: string, at: number): number | null {
  const m = /^(?:b|c)?r(#*)"/.exec(t.slice(at, at + 260))
  if (!m) return null
  const close = `"${m[1] ?? ''}`
  const end = t.indexOf(close, at + m[0].length)
  return end < 0 ? t.length : end + close.length
}

function rustBlock(t: string, at: number): number {
  let depth = 1
  let j = at + 2
  while (j < t.length && depth > 0) {
    if (t.startsWith('/*', j)) {
      depth++
      j += 2
    } else if (t.startsWith('*/', j)) {
      depth--
      j += 2
    } else j++
  }
  return j
}

function rustChar(t: string, at: number): number {
  if (t[at + 1] === '\\') return quoted(t, at, "'", true)
  const cp = t.codePointAt(at + 1)
  const width = cp !== undefined && cp > 0xffff ? 2 : 1
  return t[at + 1 + width] === "'" ? at + 2 + width : at + 1
}

export function rustSpans(t: string): Span[] {
  const spans: Span[] = []
  let i = 0
  while (i < t.length) {
    const c = t[i] ?? ''
    if (t.startsWith('//', i)) {
      const e = endOfLine(t, i)
      spans.push({ from: i, to: e })
      i = e
    } else if (t.startsWith('/*', i)) {
      const e = rustBlock(t, i)
      spans.push({ from: i, to: e })
      i = e
    } else if (c === '"') i = quoted(t, i, '"', true)
    else if (c === "'") i = rustChar(t, i)
    else if (IDENT.test(c)) {
      const raw = i > 0 && IDENT.test(t[i - 1] ?? '') ? null : rustRawString(t, i)
      if (raw !== null) i = raw
      else if (/^[bc]["']/.test(t.slice(i, i + 2)) && !IDENT.test(t[i - 1] ?? '')) i = t[i + 1] === '"' ? quoted(t, i + 1, '"', true) : rustChar(t, i + 1)
      else {
        let j = i
        while (j < t.length && IDENT.test(t[j] ?? '')) j++
        i = j
      }
    } else i++
  }
  return spans
}

export function cssSpans(t: string): Span[] {
  const spans: Span[] = []
  let i = 0
  while (i < t.length) {
    const c = t[i] ?? ''
    if (t.startsWith('/*', i)) {
      const end = t.indexOf('*/', i + 2)
      const e = end < 0 ? t.length : end + 2
      spans.push({ from: i, to: e })
      i = e
    } else if (c === '"' || c === "'") i = quoted(t, i, c, true)
    else if (/^url\(\s*[^'"\s)]/i.test(t.slice(i, i + 40)) && !/[\w-]/.test(t[i - 1] ?? '')) {
      const end = t.indexOf(')', i)
      i = end < 0 ? t.length : end + 1
    } else i++
  }
  return spans
}

const WORD_BREAK = /[\s;|&()<>]/
const HEREDOC = /^<<(-?)[ \t]*(?:\\([^\s;|&<>()]+)|'([^'\n]+)'|"([^"\n]+)"|([^\s;|&<>()'"]+))/

function shellSubstitution(t: string, at: number, close: string): number {
  let depth = 1
  let j = at
  while (j < t.length) {
    const c = t[j] ?? ''
    if (c === '\\') j += 2
    else if (c === "'") j = quoted(t, j, "'", false)
    else if (c === '"') j = shellDouble(t, j)
    else if (c === '`') j = quoted(t, j, '`', true)
    else if (close === ')' && c === '(') {
      depth++
      j++
    } else if (t.startsWith(close, j)) {
      depth--
      j += close.length
      if (depth === 0) return j
    } else j++
  }
  return t.length
}

function shellDouble(t: string, at: number): number {
  let j = at + 1
  while (j < t.length && t[j] !== '"') {
    if (t[j] === '\\') j += 2
    else if (t.startsWith('$((', j)) j = shellSubstitution(t, j + 3, '))')
    else if (t.startsWith('$(', j)) j = shellSubstitution(t, j + 2, ')')
    else if (t[j] === '`') j = quoted(t, j, '`', true)
    else j++
  }
  return Math.min(j + 1, t.length)
}

export function shellSpans(t: string, base = 0, shebang = true, indent = 0): Span[] {
  const spans: Span[] = []
  const heredocs: { delim: string; tabs: boolean }[] = []
  let i = shebang && t.startsWith('#!') ? endOfLine(t, 0) : 0
  let wordStart = true
  while (i < t.length) {
    const c = t[i] ?? ''
    if (c === '\n') {
      i++
      while (heredocs.length > 0) {
        const doc = heredocs.shift()
        if (doc === undefined) break
        for (;;) {
          if (i >= t.length) break
          const e = endOfLine(t, i)
          const line = t.slice(i, e).replace(/\r$/, '').replace(new RegExp(`^ {0,${indent}}`), '')
          i = Math.min(e + 1, t.length)
          if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.delim) break
        }
      }
      wordStart = true
    } else if (c === '\\') {
      i += 2
      wordStart = false
    } else if (c === "'") {
      i = quoted(t, i, "'", false)
      wordStart = false
    } else if (c === '"') {
      i = shellDouble(t, i)
      wordStart = false
    } else if (c === '`') {
      i = quoted(t, i, '`', true)
      wordStart = false
    } else if (c === '$' && t[i + 1] === "'") {
      i = quoted(t, i + 1, "'", true)
      wordStart = false
    } else if (t.startsWith('$((', i)) {
      i = shellSubstitution(t, i + 3, '))')
      wordStart = false
    } else if (c === '#' && wordStart) {
      const e = endOfLine(t, i)
      spans.push({ from: base + i, to: base + e })
      i = e
    } else if (c === '<' && t[i + 1] === '<' && t[i + 2] !== '<') {
      const m = HEREDOC.exec(t.slice(i, i + 200))
      if (m) {
        heredocs.push({ delim: m[2] ?? m[3] ?? m[4] ?? m[5] ?? '', tabs: m[1] === '-' })
        i += m[0].length
      } else i += 2
      wordStart = true
    } else {
      wordStart = WORD_BREAK.test(c)
      i++
    }
  }
  return spans
}

type Token = { type?: unknown; offset?: unknown; source?: unknown; props?: unknown; [k: string]: unknown }

const isToken = (x: unknown): x is Token => typeof x === 'object' && x !== null
const sourceOf = (x: unknown) => (isToken(x) && typeof x.source === 'string' ? x.source : null)

function blockBody(t: string, scalar: Token): Span | null {
  const body = sourceOf(scalar)
  if (body === null || body === '' || typeof scalar.offset !== 'number') return null
  const from = t.indexOf(body, endOfLine(t, scalar.offset))
  return from < 0 ? null : { from, to: from + body.length }
}

export function yamlSpans(t: string): Span[] {
  const spans: Span[] = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const n of node) walk(n)
      return
    }
    if (!isToken(node)) return
    if (node.type === 'comment' && typeof node.offset === 'number' && typeof node.source === 'string') spans.push({ from: node.offset, to: node.offset + node.source.length })
    if (sourceOf(node.key) === 'run' && isToken(node.value) && node.value.type === 'block-scalar') {
      const body = blockBody(t, node.value)
      if (body) {
        const text = t.slice(body.from, body.to)
        const indent = Math.min(...text.split('\n').filter((l) => l.trim() !== '').map((l) => /^ */.exec(l)?.[0].length ?? 0))
        spans.push(...shellSpans(text, body.from, false, Number.isFinite(indent) ? indent : 0))
      }
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'source' && typeof v === 'object') walk(v)
  }
  for (const doc of new Parser().parse(t)) walk(doc)
  return spans.sort((a, b) => a.from - b.from)
}

export function commentSpans(path: string, text: string): Span[] {
  switch (kindOf(path)) {
    case 'rust':
      return rustSpans(text)
    case 'css':
      return cssSpans(text)
    case 'shell':
      return shellSpans(text)
    case 'yaml':
      return yamlSpans(text)
    default:
      return []
  }
}

const blankBetween = (t: string, from: number, to: number) => /^[ \t\r]*$/.test(t.slice(from, to))
const startOfLine = (t: string, at: number) => t.lastIndexOf('\n', at - 1) + 1

type Removal = Span & { line: boolean; insert?: string }

function removalOf(t: string, s: Span): Removal {
  const lineFrom = startOfLine(t, s.from)
  const lineTo = endOfLine(t, s.to)
  if (blankBetween(t, lineFrom, s.from) && blankBetween(t, s.to, lineTo)) return { from: lineFrom, to: Math.min(lineTo + 1, t.length), line: true }
  let from = s.from
  while (from > lineFrom && /[ \t]/.test(t[from - 1] ?? '')) from--
  return IDENT.test(t[from - 1] ?? '') && IDENT.test(t[s.to] ?? '') ? { from, to: s.to, line: false, insert: ' ' } : { from, to: s.to, line: false }
}

const isBlankLineAt = (t: string, at: number) => at < t.length && blankBetween(t, at, endOfLine(t, at))

export function stripComments(path: string, text: string): string {
  const removals: Removal[] = []
  for (const r of commentSpans(path, text).map((s) => removalOf(text, s))) {
    const last = removals.at(-1)
    if (last && r.from <= last.to && (last.line || !r.line)) last.to = Math.max(last.to, r.to)
    else removals.push(r)
  }
  for (const r of removals) {
    if (!r.line) continue
    const before = r.from === 0 || isBlankLineAt(text, startOfLine(text, r.from - 1))
    if (before && isBlankLineAt(text, r.to) && !removals.some((o) => o !== r && o.from === r.to)) r.to = Math.min(endOfLine(text, r.to) + 1, text.length)
  }
  let out = text
  for (const r of [...removals].reverse()) out = out.slice(0, r.from) + (r.insert ?? '') + out.slice(r.to)
  return isBlankLineAt(text, 0) ? out : out.replace(/^(?:[ \t\r]*\n)+/, '')
}

export const lineOf = (t: string, at: number) => t.slice(0, at).split('\n').length

export function trackedFiles(root: string): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 1 << 26 })
    .toString('utf8')
    .split('\0')
    .filter((f) => kindOf(f) !== null && !SKIP.test(f))
}

export function scanRepository(root: string): string[] {
  return trackedFiles(root).flatMap((f) => {
    const text = readFileSync(join(root, f), 'utf8')
    return commentSpans(f, text).map((s) => `${f}:${lineOf(text, s.from)}: ${text.slice(s.from, Math.min(s.to, s.from + 80)).split('\n')[0]}`)
  })
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2)
  const files = args.filter((a) => a !== '--fix')
  const picked = files.length > 0 ? files.filter((f) => kindOf(f) !== null) : trackedFiles(ROOT)
  if (args.includes('--fix')) {
    for (const f of picked) {
      const path = join(ROOT, f)
      const text = readFileSync(path, 'utf8')
      const out = stripComments(f, text)
      if (out !== text) writeFileSync(path, out)
    }
  } else {
    const found = picked.flatMap((f) => {
      const text = readFileSync(join(ROOT, f), 'utf8')
      return commentSpans(f, text).map((s) => `${f}:${lineOf(text, s.from)}`)
    })
    console.log(found.join('\n'))
    console.log(`${found.length} comments`)
  }
}
