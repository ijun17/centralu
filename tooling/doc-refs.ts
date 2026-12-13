import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, basename, posix } from 'node:path'

interface Doc {
  numbers: Set<string>
  titles: string[]
  anchors: Set<string>
}

export interface DocIndex {
  byPath: Map<string, Doc>
  byName: Map<string, Doc>
  bySuffix: Map<string, string[]>
  folders: Set<string>
}

const TEXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|rs|md|yml|yaml|sh|toml|html|json|txt)$/
const MAX_BYTES = 1_000_000

export function trackedFiles(root: string): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 1 << 26 })
    .toString('utf8')
    .split('\0')
    .filter((f) => TEXT.test(f))
}

const clean = (t: string) => t.replace(/[`*_]|\[([^\]]*)\]\([^)]*\)/g, '$1').trim().toLowerCase()

export const anchorOf = (t: string) =>
  t
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .split(/(`+[^`]*`+)/)
    .map((part, i) => (i % 2 ? part : part.replace(/(?<![\p{L}\p{N}_])(_+)(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}_])/gu, '$2')))
    .join('')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-')

const blank = (code: string) => code.replace(/[^\n]/g, '·')

const unfenced = (text: string) => {
  let fence = false
  return text
    .split('\n')
    .map((line) => {
      const mark = /^\s*(```|~~~)/.test(line)
      if (mark) fence = !fence
      return mark || fence ? blank(line) : line
    })
    .join('\n')
}

const CODE = /(?<!`)(`+)(?!`)((?:(?!\n[ \t]*\n)[\s\S])*?)(?<!`)\1(?!`)/g
const NAME_ONLY = /^(?:[\w.-]+\/)*[A-Za-z][\w-]*\.md$/

const prose = (text: string) =>
  unfenced(text).replace(CODE, (span: string, _: string, inner: string) => (NAME_ONLY.test(inner.trim()) ? span : blank(span)))

export function targets(text: string): Doc {
  const numbers = new Set<string>()
  const titles: string[] = []
  const anchors = new Set<string>()
  let under = ''
  for (const line of unfenced(text).split('\n')) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) {
      const text = heading[1] ?? ''
      const num = /^(?:§\s*)?(\d+(?:\.\d+)*)\.?(?:\s+|$)/.exec(text)
      under = num?.[1] ?? ''
      if (num) numbers.add(under)
      titles.push(clean(num ? text.slice(num[0].length) : text))
      anchors.add(anchorOf(text))
      continue
    }
    const item = under ? /^(\d+)\. /.exec(line) : null
    if (item) numbers.add(`${under}.${item[1]}`)
    const lead = /^\s*(?:[-*] |\d+\. )?\*\*(.+?)\.?\*\*/.exec(line)
    if (lead) titles.push(clean(lead[1] ?? ''))
  }
  return { numbers, titles, anchors }
}

export function losesTargets(path: string, before: () => string | null, after: () => string | null): boolean {
  const was = before()
  if (was === null) return FOLDER_INDEX.test(path)
  const now = after()
  if (now === null) return true
  const [b, a] = [targets(was), targets(now)]
  return [...b.numbers].some((n) => !a.numbers.has(n)) || b.titles.some((t) => !a.titles.includes(t)) || [...b.anchors].some((x) => !a.anchors.has(x))
}

export function indexDocs(root: string, files: string[]): DocIndex {
  return indexTexts(new Map(files.filter((f) => f.endsWith('.md')).map((f) => [f, readFileSync(join(root, f), 'utf8')])))
}

const FOLDER_INDEX = /^docs\/([\w-]+)\/README\.md$/

export function indexTexts(texts: Map<string, string>): DocIndex {
  const folders = new Set<string>()
  for (const f of texts.keys()) {
    const m = FOLDER_INDEX.exec(f)
    if (m?.[1]) folders.add(m[1])
  }
  const byPath: DocIndex['byPath'] = new Map()
  const byName: DocIndex['byName'] = new Map()
  const bySuffix: DocIndex['bySuffix'] = new Map()
  for (const [f, text] of texts) {
    const doc = targets(text)
    byPath.set(f, doc)
    const parts = f.replace(/\.md$/, '').split('/')
    for (let i = 0; i < parts.length; i++) {
      const suffix = parts.slice(i).join('/')
      bySuffix.set(suffix, [...(bySuffix.get(suffix) ?? []), f])
    }
    if ((f.includes('/') && !f.startsWith('docs/')) || folders.has(f.split('/')[1] ?? '')) continue
    const name = basename(f, '.md').toLowerCase()
    const entry = byName.get(name) ?? { numbers: new Set<string>(), titles: [], anchors: new Set<string>() }
    for (const n of doc.numbers) entry.numbers.add(n)
    entry.titles.push(...doc.titles)
    byName.set(name, entry)
  }
  return { byPath, byName, bySuffix, folders: new Set([...folders].map((f) => f.toLowerCase())) }
}

function splitNote(name: string, path: string, index: DocIndex): string | undefined {
  const [folder = '', ...rest] = path.toLowerCase().split('/')
  if (!index.folders.has(folder)) return undefined
  return rest.length ? `${name}.md is no file of the ${folder}/ folder` : `${name}.md is a folder now: cite the file under it`
}

function lookup(name: string, index: DocIndex, from?: string): Doc | string | undefined {
  const base = basename(name).toLowerCase()
  if (from && /^\.\.?\//.test(name)) {
    const path = posix.normalize(posix.join(posix.dirname(from), `${name}.md`))
    return index.byPath.get(path) ?? (path.startsWith('docs/') ? splitNote(name, path.slice('docs/'.length, -'.md'.length), index) : undefined)
  }
  const beside = from && !name.includes('/') ? index.byPath.get(posix.join(posix.dirname(from), `${name}.md`)) : undefined
  if (beside) return beside
  if (name.includes('/')) {
    const path = name.replace(/^(?:\.{1,2}\/)+/, '').replace(/^docs\//, '')
    const found = index.bySuffix.get(path) ?? []
    if (found.length === 1) return index.byPath.get(found[0] ?? '')
    const note = path.includes('/') ? splitNote(name, path, index) : undefined
    if (note) return note
  }
  if (index.folders.has(base) && !index.byName.has(base)) return `${name}.md is a folder now: cite the file under it`
  return index.byName.get(base)
}

const DOC = String.raw`((?:[\w.-]+/)*[A-Za-z][\w-]*?)(\.md)?`
const SECTION = String.raw`§\s?(\d+(?:\.\d+)*)`
const GAP = '(?:`|\\]\\([^)]*\\))?,?\\s+(?:(?:\\/\\/[\\/!]?|\\*|#)\\s+)?'
const NUMBERED = new RegExp(String.raw`(?<![\w./-])${DOC}${GAP}(${SECTION}(?:\s*(?:,|/|and|or|&|–|—|-|to)\s*${SECTION})*)`, 'g')
const QUOTED = new RegExp(String.raw`(?<![\w./-])${DOC}\.md${GAP}["“«]([^"”»\n]{3,80})["”»]`, 'g')
const ID = String.raw`[A-Z]{2}\d+[a-z]?`
const RULE = new RegExp(String.raw`(?<![\w./-])${DOC}${GAP}(${ID}(?:\s*(?:,|and|or|&)\s*${ID})*)(?![\w-])`, 'g')
const PLAIN = /(?<![\w./-])((?:[\w.-]+\/)*[A-Za-z][\w-]*)\.md(?![\w-])/g
const LINK = /\]\(([^)\s#]*?\.md)?(?:#([^)\s]+))?\)/g

export function danglingRefs(written: string, index: DocIndex, file?: string): string[] {
  const text = file?.endsWith('.md') ? prose(written) : written
  const found: string[] = []
  const lineOf = (at: number) => text.slice(0, at).split('\n').length
  const old = /^docs\/([\w-]+)\.md$/.exec(file ?? '')?.[1]
  if (old && index.folders.has(old.toLowerCase())) found.push(`1: docs/${old}/README.md holds this document now: the single file cannot come back`)
  const docOf = (at: number, name: string, md: string) => {
    const doc = lookup(name, index, md ? file : undefined)
    if (typeof doc === 'string') found.push(`${lineOf(at)}: ${doc}`)
    else if (!doc && md && /^(?:docs|\.\.?)\//.test(name)) found.push(`${lineOf(at)}: ${name}.md does not exist`)
    return typeof doc === 'object' ? doc : undefined
  }
  for (const m of text.includes('§') ? text.matchAll(NUMBERED) : []) {
    const [, name = '', md = '', sections = ''] = m
    const doc = docOf(m.index, name, md)
    if (!doc) continue
    for (const [, n = ''] of sections.matchAll(/§\s?(\d+(?:\.\d+)*)/g)) if (!doc.numbers.has(n)) found.push(`${lineOf(m.index)}: ${name}${md} has no section ${n}`)
  }
  for (const m of text.includes('.md') ? text.matchAll(QUOTED) : []) {
    const [whole, name = '', , quoted = ''] = m
    const end = m.index + whole.length - 1
    const title = written.slice(end - quoted.length, end)
    const doc = docOf(m.index, name, '.md')
    if (!doc) continue
    const wanted = clean(title)
    if (!doc.titles.some((t) => t.startsWith(wanted))) found.push(`${lineOf(m.index)}: ${name}.md has no heading "${title}"`)
  }
  for (const m of /[A-Z]{2}\d/.test(text) ? text.matchAll(RULE) : []) {
    const [, name = '', md = '', ids = ''] = m
    const doc = docOf(m.index, name, md)
    if (!doc) continue
    for (const [id] of ids.matchAll(new RegExp(ID, 'g'))) if (!doc.titles.some((t) => t.startsWith(`${id.toLowerCase()}.`))) found.push(`${lineOf(m.index)}: ${name}${md} has no rule ${id}`)
  }
  for (const m of text.includes('.md') ? text.matchAll(PLAIN) : []) {
    const doc = lookup(m[1] ?? '', index, file)
    if (typeof doc === 'string') found.push(`${lineOf(m.index)}: ${doc}`)
  }
  if (file?.endsWith('.md'))
    for (const m of text.matchAll(LINK)) {
      const [whole, target, anchor] = m
      if (!target && !anchor) continue
      const path = target ? posix.normalize(posix.join(posix.dirname(file), target)) : file
      if (path.startsWith('../') || /^[a-z]+:/i.test(target ?? '') || target?.startsWith('/')) continue
      const doc = index.byPath.get(path)
      if (!doc) found.push(`${lineOf(m.index)}: ${whole.slice(2, -1)} is no document`)
      else if (anchor && !doc.anchors.has(anchor)) found.push(`${lineOf(m.index)}: ${path} has no heading #${anchor}`)
    }
  return [...new Set(found)].sort((a, b) => parseInt(a) - parseInt(b))
}

export function scanRepository(root: string): string[] {
  const texts = new Map(trackedFiles(root).map((f) => [f, readFileSync(join(root, f), 'utf8')]))
  const index = indexTexts(new Map([...texts].filter(([f]) => f.endsWith('.md'))))
  const own = new Set(['tooling/doc-refs.ts', 'tooling/doc-refs.test.ts'])
  const findings: string[] = []
  for (const [f, text] of texts) {
    if (own.has(f) || text.length > MAX_BYTES || (!f.endsWith('.md') && !(text.includes('§') || text.includes('.md')))) continue
    for (const what of danglingRefs(text, index, f)) findings.push(`${f}:${what}`)
  }
  return findings
}
