// What the quality check (scripts/quality.mjs, #2626) reads out of TypeScript source: functions as normalized token shingles,
// top-level helper names, and prose literals as word shingles; and how alike two of them are.
//
// open_pr runs main's copy of this folder (scripts/pre-pr.mjs): import nothing from outside `scripts/`. TypeScript is the
// checked-out repository's own, passed in.

/** A function shorter than this, in tokens, is not compared: short bodies look alike by accident */
export const FUNCTION_MIN_TOKENS = 60
/** A helper shorter than this, in tokens, does not count as a helper of that name (a one-line re-export, a stub) */
export const HELPER_MIN_TOKENS = 8
/** A literal with fewer words than this is not prose */
export const PROSE_MIN_WORDS = 8
/** Names many files define on purpose, each its own: not one helper written twice */
const COMMON_NAMES = /^(default|render|handler|run|main|start|stop|close|open|load|init)$/

const SHINGLE = 5

/** Jaccard similarity of two sets */
export function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  let shared = 0
  for (const x of small) if (large.has(x)) shared++
  return shared / (a.size + b.size - shared)
}

/**
 * A class list for CSS (Tailwind) rather than prose: every word looks like a class, and half of them at least carry what
 * English words do not (a dash, a colon, a bracket, a slash or a digit).
 */
export function isClassList(text) {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length || !words.every((w) => /^!?[a-z0-9:\-[\]/.%#()_,=&>~+@*'"]+$/.test(w))) return false
  return words.filter((w) => /[-:[/\d]/.test(w)).length * 2 >= words.length
}

/** The word 3-grams of a literal's text, lowercased, punctuation dropped; null when it has fewer than PROSE_MIN_WORDS words */
export function proseShingles(text) {
  const words = text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean)
  if (words.length < PROSE_MIN_WORDS) return null
  const set = new Set()
  for (let i = 0; i + 3 <= words.length; i++) set.add(words.slice(i, i + 3).join(' '))
  return set
}

/**
 * The functions, top-level helpers and prose literals of one file. `ts` is the typescript module; `file` the path from the
 * repository root, with forward slashes. Each function: { file, name, line, end, top, tokens, shingles }; `top` when it is a
 * top-level declaration (a function, or a const holding one). Each literal: { file, line, text, shingles, classes }.
 */
export function codeUnits(ts, file, text) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const K = ts.SyntaxKind
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1
  /** Identifiers become I, strings S and numbers N, so a copy with other names and messages still matches */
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
      // A declaration list's statement is the file's own child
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
      // A template's spans may hold literals of their own
      if (!ts.isTemplateExpression(n)) return
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return { functions, literals }
}

/** A function worth comparing for likeness */
export const comparable = (f) => f.tokens >= FUNCTION_MIN_TOKENS

/** A top-level helper under a name one file defines for itself, which another file defining it too would duplicate */
export const helperName = (f) => (f.top && f.name && f.tokens >= HELPER_MIN_TOKENS && !COMMON_NAMES.test(f.name) && !f.frontDoor ? f.name : null)


/**
 * Groups of functions in different files whose shingles are `threshold` alike or more, found by MinHash with locality-sensitive
 * hashing (64 hashes in 16 bands) and confirmed by their exact similarity. Answers each group as its functions.
 */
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
    // A bucket this full is boilerplate every file has, not a copy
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

/** Each helper name defined at the top level of two files or more, with those files */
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

/** Pairs of literals in different files whose word 3-grams are `threshold` alike or more, through an index of shared 3-grams */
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
    // A 3-gram this common says nothing about two literals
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
