export const FUNCTION_MIN_TOKENS = 60
export const HELPER_MIN_TOKENS = 8
export const PROSE_MIN_WORDS = 8
const COMMON_NAMES = /^(default|render|handler|run|main|start|stop|close|open|load|init)$/

const SHINGLE = 5

export function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  let shared = 0
  for (const x of small) if (large.has(x)) shared++
  return shared / (a.size + b.size - shared)
}

export function isClassList(text) {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length || !words.every((w) => /^!?[a-z0-9:\-[\]/.%#()_,=&>~+@*'"]+$/.test(w))) return false
  return words.filter((w) => /[-:[/\d]/.test(w)).length * 2 >= words.length
}

export function proseShingles(text) {
  const words = text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean)
  if (words.length < PROSE_MIN_WORDS) return null
  const set = new Set()
  for (let i = 0; i + 3 <= words.length; i++) set.add(words.slice(i, i + 3).join(' '))
  return set
}

export function codeUnits(ts, file, text) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const K = ts.SyntaxKind
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1
  const normalized = (node) => {
    const out = []
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, sf.languageVariant, node.getText(sf))
    for (let t = scanner.scan(); t !== K.EndOfFileToken; t = scanner.scan()) {
      if (t === K.Identifier) out.push('I')
      else if (t === K.StringLiteral || t === K.NoSubstitutionTemplateLiteral || (t >= K.TemplateHead && t <= K.TemplateTail)) out.push('S')
      else if (t === K.NumericLiteral) out.push('N')
      else out.push(String(t))
    }
    return out
  }
  const functions = []
  const literals = []
  const visit = (n) => {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n.body) {
      const tokens = normalized(n.body)
      const holder = ts.isVariableDeclaration(n.parent) ? n.parent : null
      const name = n.name?.getText(sf) ?? (holder && ts.isIdentifier(holder.name) ? holder.name.text : null)
      const top = (ts.isFunctionDeclaration(n) && n.parent === sf) || (holder !== null && holder.parent?.parent?.parent === sf)
      const shingles = new Set()
      for (let i = 0; i + SHINGLE <= tokens.length; i++) shingles.add(tokens.slice(i, i + SHINGLE).join(','))
      functions.push({ file, name, line: lineOf(n.getStart(sf)), end: lineOf(n.getEnd()), top, tokens: tokens.length, shingles })
    }
    let literal = null
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) literal = n.text
    else if (ts.isTemplateExpression(n)) literal = n.head.text + n.templateSpans.map((s) => ` X ${s.literal.text}`).join('')
    else if (ts.isJsxText(n)) literal = n.text
    if (literal !== null) {
      const shingles = proseShingles(literal)
      if (shingles) literals.push({ file, line: lineOf(n.getStart(sf)), end: lineOf(n.getEnd()), text: literal.replace(/\s+/g, ' ').trim(), shingles, classes: isClassList(literal) })
      if (!ts.isTemplateExpression(n)) return
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return { functions, literals }
}

export const comparable = (f) => f.tokens >= FUNCTION_MIN_TOKENS

export const helperName = (f) => (f.top && f.name && f.tokens >= HELPER_MIN_TOKENS && !COMMON_NAMES.test(f.name) && !f.frontDoor ? f.name : null)


export function similarClusters(functions, threshold) {
  const fns = functions.filter(comparable)
  const HASHES = 64
  const BANDS = 16
  const ROWS = HASHES / BANDS
  const hash = (s, seed) => {
    let h = 2166136261 ^ seed
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return h >>> 0
  }
  const signatures = fns.map((fn) =>
    Array.from({ length: HASHES }, (_, k) => {
      let min = 0xffffffff
      for (const s of fn.shingles) min = Math.min(min, hash(s, Math.imul(k, 2654435761)))
      return min
    }),
  )
  const buckets = new Map()
  signatures.forEach((sig, i) => {
    for (let b = 0; b < BANDS; b++) {
      const key = `${b}:${sig.slice(b * ROWS, b * ROWS + ROWS).join('.')}`
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(i)
    }
  })
  const parent = fns.map((_, i) => i)
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])))
  const seen = new Set()
  const joined = new Set()
  for (const ids of buckets.values()) {
    if (ids.length < 2 || ids.length > 200) continue
    for (let a = 0; a < ids.length; a++) {
      for (let b = a + 1; b < ids.length; b++) {
        const key = `${ids[a]},${ids[b]}`
        if (seen.has(key)) continue
        seen.add(key)
        const [x, y] = [fns[ids[a]], fns[ids[b]]]
        if (x.file === y.file || jaccard(x.shingles, y.shingles) < threshold) continue
        parent[find(ids[a])] = find(ids[b])
        joined.add(ids[a]).add(ids[b])
      }
    }
  }
  const groups = new Map()
  for (const i of joined) {
    const r = find(i)
    if (!groups.has(r)) groups.set(r, [])
    groups.get(r).push(fns[i])
  }
  return [...groups.values()]
}

export function sameNameHelpers(functions) {
  const files = new Map()
  for (const f of functions) {
    const name = helperName(f)
    if (!name) continue
    if (!files.has(name)) files.set(name, new Set())
    files.get(name).add(f.file)
  }
  return [...files].filter(([, set]) => set.size > 1).map(([name, set]) => ({ name, files: [...set].sort() }))
}

export function similarLiterals(literals, threshold) {
  const index = new Map()
  literals.forEach((l, i) => {
    for (const s of l.shingles) {
      if (!index.has(s)) index.set(s, [])
      index.get(s).push(i)
    }
  })
  const shared = new Map()
  for (const ids of index.values()) {
    if (ids.length > 60) continue
    for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) shared.set(`${ids[a]},${ids[b]}`, (shared.get(`${ids[a]},${ids[b]}`) ?? 0) + 1)
  }
  const pairs = []
  for (const [key, n] of shared) {
    const [i, j] = key.split(',').map(Number)
    const [a, b] = [literals[i], literals[j]]
    if (a.file === b.file) continue
    const similarity = n / (a.shingles.size + b.shingles.size - n)
    if (similarity >= threshold) pairs.push({ a, b, similarity })
  }
  return pairs
}
