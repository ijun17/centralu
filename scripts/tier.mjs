import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const RULES_FILE = '.centralu/tiers.json'
export const TIERS = ['auto', 'light', 'deep', 'person']
export const LABEL_PREFIX = 'tier:'

export function globToRegExp(glob, flags = '') {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      const atStart = i === 0 || glob[i - 1] === '/'
      if (atStart && glob[i + 2] === '/') {
        re += '(?:[^/]+/)*'
        i += 2
      } else if (atStart && i + 2 === glob.length) {
        re += '.*'
        i += 1
      } else throw new Error(`${glob}: ** stands only for whole folders (a/**/b, a/**, **/b).`)
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const end = glob.indexOf('}', i)
      if (end < 0) throw new Error(`${glob}: a { has no }.`)
      const parts = glob.slice(i + 1, end).split(',')
      if (parts.some((p) => /[*?{/]/.test(p))) throw new Error(`${glob}: {a,b} takes plain names only.`)
      re += `(?:${parts.map(escape).join('|')})`
      i = end
    } else re += escape(c)
  }
  return new RegExp(`^${re}$`, flags)
}

export function globNames(glob) {
  for (const m of glob.matchAll(/\{([^}]*)\}/g)) {
    const end = glob.indexOf('/', m.index)
    if (/[*?]/.test(glob.slice(glob.lastIndexOf('/', m.index) + 1, end < 0 ? undefined : end))) continue
    return m[1].split(',').flatMap((name) => globNames(glob.slice(0, m.index) + name + glob.slice(m.index + m[0].length)))
  }
  return [glob]
}

const escape = (s) => s.replace(/[.+^$()|[\]\\}]/g, '\\$&')

export function parseRules(text, source = RULES_FILE) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch (e) {
    throw new Error(`${source} is not JSON: ${e.message}`)
  }
  const fail = (why) => {
    throw new Error(`${source}: ${why}`)
  }
  if (JSON.stringify(raw?.tiers) !== JSON.stringify(TIERS)) fail(`tiers must be ${JSON.stringify(TIERS)}, lowest first.`)
  if (!TIERS.includes(raw.fallback) || raw.fallback === 'person') fail('fallback must be auto, light or deep.')
  if (!Array.isArray(raw.rules)) fail('rules must be a list.')
  const ids = new Set()
  const rules = raw.rules.map((r, n) => {
    const at = `rule ${r?.id ?? n + 1}`
    if (typeof r?.id !== 'string' || !r.id) fail(`rule ${n + 1} has no id.`)
    if (ids.has(r.id)) fail(`two rules are called ${r.id}.`)
    ids.add(r.id)
    if (!TIERS.includes(r.tier)) fail(`${at}: no tier is called ${r.tier}.`)
    if (r.tier === 'person') fail(`${at}: person is set by hand, never by path.`)
    if (typeof r.why !== 'string' || !r.why.trim()) fail(`${at} needs its why.`)
    if (r.ignoreCase !== undefined && typeof r.ignoreCase !== 'boolean') fail(`${at}: ignoreCase is true or false.`)
    const flags = r.ignoreCase ? 'i' : ''
    const globs = (list, key) => {
      if (list === undefined && key !== 'paths') return []
      if (!Array.isArray(list) || (key === 'paths' && !list.length) || list.some((g) => typeof g !== 'string' || !g)) fail(`${at}: ${key} must be a list of globs.`)
      return list.map((g) => {
        try {
          return globToRegExp(g, flags)
        } catch (e) {
          return fail(`${at}: ${e.message}`)
        }
      })
    }
    return { id: r.id, tier: r.tier, why: r.why.trim(), paths: globs(r.paths, 'paths'), except: globs(r.except, 'except'), exceptAdded: globs(r.exceptAdded, 'exceptAdded') }
  })
  return { fallback: raw.fallback, rules }
}

const rank = (tier) => TIERS.indexOf(tier)
const higher = (a, b) => (rank(b) > rank(a) ? b : a)

function ownTier(p, rules, added = false) {
  const out = (r) => r.except.some((re) => re.test(p)) || (added && r.exceptAdded.some((re) => re.test(p)))
  const hits = rules.rules.filter((r) => r.paths.some((re) => re.test(p)) && !out(r))
  if (!hits.length) return { tier: rules.fallback, rules: [] }
  const tier = hits.map((r) => r.tier).reduce(higher)
  return { tier, rules: hits.filter((r) => r.tier === tier).map((r) => r.id) }
}

const CODE_EXTENSIONS = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs']
export const isCode = (path) => CODE_EXTENSIONS.includes(/\.([^./]+)$/.exec(path)?.[1] ?? '')

export function subjectsOf(path) {
  const m = /^(.+?)\.(?:test|test-helpers)\.([cm]?[jt]sx?)$/.exec(path)
  if (m) return [m[2], ...CODE_EXTENSIONS.filter((e) => e !== m[2])].map((e) => `${m[1]}.${e}`)
  const rs = /^(.+)\/tests\.rs$/.exec(path)
  return rs ? [`${rs[1]}/mod.rs`, `${rs[1]}.rs`] : []
}

export const MODES = { link: '120000', submodule: '160000', executable: '100755', absent: '000000' }

export function modeTier(entry) {
  if (!entry) return null
  const sides = [entry.oldMode, entry.newMode]
  if (sides.includes(MODES.link)) return { tier: 'deep', mode: 'a symbolic link' }
  if (sides.includes(MODES.submodule)) return { tier: 'deep', mode: 'a submodule' }
  if (entry.newMode === MODES.executable) return { tier: 'light', mode: 'an executable file' }
  return null
}

export function tierOfFile(path, rules, entry = null, newTest = false, tightens = false) {
  const p = String(path).split('\\').join('/').replace(/^\.\//, '')
  let best = { path: p, ...ownTier(p, rules, entry?.oldMode === MODES.absent) }
  for (const s of subjectsOf(p)) {
    const t = ownTier(s, rules)
    if (rank(t.tier) > rank(best.tier)) best = { path: p, ...t, tests: s }
  }
  if (newTest && rank(best.tier) > rank(NEW_TEST_TIER)) best = { path: p, tier: NEW_TEST_TIER, rules: [], newTest: best.tier }
  else if (tightens && rank(best.tier) > rank(TIGHTENED_TIER)) best = { path: p, tier: TIGHTENED_TIER, rules: [], tightens: best.tier }
  const m = modeTier(entry)
  if (m && rank(m.tier) > rank(best.tier)) best = { path: p, tier: m.tier, rules: [], mode: m.mode }
  return best
}

export function classify(paths, rules, modes = new Map(), newTests = new Set(), tightened = new Set()) {
  const files = [...new Set(paths)].map((p) => tierOfFile(p, rules, modes.get(p) ?? null, newTests.has(p), tightened.has(p)))
  const tier = files.map((f) => f.tier).reduce(higher, 'auto')
  const counts = Object.fromEntries(TIERS.map((t) => [t, files.filter((f) => f.tier === t).length]).filter(([, n]) => n))
  return { tier, files, because: files.filter((f) => f.tier === tier), counts }
}

export function reasonOf(file, rules) {
  if (file.mode) return file.mode
  if (file.newTest) return `a new file of plain tests, else ${file.newTest}`
  if (file.tightens) return `only tightens its exceptions, else ${file.tightens}`
  if (!file.rules.length) return `no rule matches: ${rules.fallback}`
  return `${file.rules.join(', ')}${file.tests ? `, as the test of ${file.tests}` : ''}`
}

export function unjudged(why) {
  return { tier: 'deep', files: [], because: [], counts: {}, rulesFrom: null, unjudged: why, line: `Tier: deep (${why}).`, text: `tier: deep\n${why}, so it is deep.` }
}

export function tierLine(result, rules, max = 4) {
  if (!result.files.length) return 'Tier: auto (no files changed).'
  const named = result.because.slice(0, max).map((f) => `\`${f.path}\` (${reasonOf(f, rules)})`)
  const more = result.because.length - named.length
  const others = Object.entries(result.counts)
    .filter(([t]) => t !== result.tier)
    .map(([t, n]) => `${n} ${t}`)
  return `Tier: ${result.tier}, from ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}${others.length ? `; the other files: ${others.join(', ')}` : ''}.`
}

export function report(result, rules) {
  const byId = new Map(rules.rules.map((r) => [r.id, r]))
  const lines = [`tier: ${result.tier}`]
  if (!result.files.length) return [...lines, 'No files changed.'].join('\n')
  lines.push(`${result.because.length} file(s) put it there:`)
  for (const f of result.because) {
    lines.push(`  ${f.path}${f.tests ? ` (a test of ${f.tests}, which takes its tier)` : ''}`)
    if (f.mode) lines.push(`      ${f.mode}, so ${f.tier} whatever its name says`)
    else if (f.newTest) lines.push(`      a new test file of plain tests, so at most ${NEW_TEST_TIER} (by its name: ${f.newTest})`)
    else if (f.tightens) lines.push(`      only lowers or takes out exceptions, so at most ${TIGHTENED_TIER} (by its name: ${f.tightens})`)
    else if (!f.rules.length) lines.push(`      no rule matches it, so ${rules.fallback} (${RULES_FILE} "fallback")`)
    for (const id of f.rules) lines.push(`      ${id}: ${byId.get(id).why}`)
  }
  const others = Object.entries(result.counts).filter(([t]) => t !== result.tier)
  if (others.length) lines.push(`The other files: ${others.map(([t, n]) => `${n} ${t}`).join(', ')}.`)
  return lines.join('\n')
}

export function tierOfLabels(labels) {
  const tiers = (labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name)).filter((l) => typeof l === 'string' && l.startsWith(LABEL_PREFIX)).map((l) => l.slice(LABEL_PREFIX.length)).filter((t) => TIERS.includes(t))
  return tiers.length ? tiers.reduce(higher) : 'deep'
}

const SCRIPT_KINDS = { ts: 'TS', mts: 'TS', cts: 'TS', tsx: 'TSX', js: 'JS', mjs: 'JS', cjs: 'JS', jsx: 'JSX' }
const scriptKindOf = (path) => SCRIPT_KINDS[/\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? '']

function typescriptAt(root) {
  try {
    const ts = createRequire(join(root, 'package.json'))('typescript')
    return typeof ts?.createSourceFile === 'function' ? ts : null
  } catch {
    return null
  }
}

export const NEW_TEST_TIER = 'light'

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/
const TEST_CALLS = new Set(['it', 'test', 'describe'])
const PLAIN_VITEST = new Set(['it', 'test', 'describe', 'expect'])
const RELATIVE = /^\.\.?\//
const REACHING = new Set(['vi', 'vitest', 'process', 'globalThis', 'global', 'window', 'self', 'require', 'eval', 'Function', 'constructor', 'beforeEach', 'beforeAll', 'afterEach', 'afterAll', 'onTestFinished', 'onTestFailed'])

export function plainNewTest(path, text, ts) {
  if (!TEST_FILE.test(path) || !ts) return false
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind[scriptKindOf(path)])
  if (!Array.isArray(sf.parseDiagnostics) || sf.parseDiagnostics.length) return false
  const testCall = (s) => ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && ts.isIdentifier(s.expression.expression) && TEST_CALLS.has(s.expression.expression.text)
  const plainImport = (s) => {
    if (!ts.isImportDeclaration(s) || !s.importClause || !ts.isStringLiteral(s.moduleSpecifier)) return false
    const from = s.moduleSpecifier.text
    if (RELATIVE.test(from)) return true
    const named = s.importClause.namedBindings
    return from === 'vitest' && !s.importClause.name && named !== undefined && ts.isNamedImports(named) && named.elements.every((e) => PLAIN_VITEST.has((e.propertyName ?? e.name).text))
  }
  if (!sf.statements.every((s) => testCall(s) || plainImport(s))) return false
  let plain = true
  const visit = (node) => {
    if (!plain) return
    if (ts.isIdentifier(node) && REACHING.has(node.text)) plain = false
    else if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && ts.isIdentifier(node.expression) && TEST_CALLS.has(node.expression.text)) plain = false
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) plain = false
    else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) plain = false
    else ts.forEachChild(node, visit)
  }
  visit(sf)
  return plain
}

export const TIGHTENED_TIER = 'light'

const EXCEPTION_LISTS = new Set(['tooling/guard-exceptions.js'])
const CEILINGS = new Set(['EXCEPTIONS'])
const EXPORT_START = /^export const (\w+)/

const NUMBER_ENTRY = /^\s*(['"])[^'"]+\1:\s*\d+,?\s*$/
const BLOCK_START = /^\s*(['"])[^'"]+\1:\s*\{\s*$/
const BLOCK_END = /^\s*\},?\s*$/

const VALUE_LINE = /^(\s*(?:(['"])[^'"]+\2|count)\s*:\s*)(\d+)(,?\s*)$/

function oneNumberLowered(before, after) {
  const [a, b] = [VALUE_LINE.exec(before), VALUE_LINE.exec(after)]
  return Boolean(a && b && a[1] === b[1] && a[4] === b[4] && Number(b[3]) < Number(a[3]))
}

function wholeEntriesRemoved(lines) {
  if (lines.every((l) => NUMBER_ENTRY.test(l))) return true
  if (!BLOCK_START.test(lines[0]) || !BLOCK_END.test(lines.at(-1))) return false
  let depth = 0
  for (const [i, l] of lines.entries()) {
    depth += (l.match(/\{/g) ?? []).length - (l.match(/\}/g) ?? []).length
    if (depth <= 0 && i < lines.length - 1) return false
  }
  return depth === 0
}

export function onlyTightens(before, after) {
  const [a, b] = [before.split('\n'), after.split('\n')]
  if (before === after) return false
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
  const exportAt = (line) => {
    for (let k = line; k >= 0; k--) {
      const m = EXPORT_START.exec(a[k] ?? '')
      if (m) return m[1]
    }
    return null
  }
  const runs = []
  let run = { removed: [], added: [], at: 0 }
  let [i, j] = [0, 0]
  const close = () => {
    if (run.removed.length || run.added.length) runs.push(run)
    run = { removed: [], added: [], at: i }
  }
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      close()
      i++
      j++
    } else if (j < b.length && (i === a.length || lcs[i][j + 1] >= lcs[i + 1][j])) run.added.push(b[j++])
    else run.removed.push(a[i++])
  }
  close()
  return runs.every(({ removed, added, at }) =>
    CEILINGS.has(exportAt(Math.min(at, a.length - 1))) && (added.length ? added.length === removed.length && added.every((l, k) => oneNumberLowered(removed[k], l)) : wholeEntriesRemoved(removed)),
  )
}

function tightenedPaths(root, entries) {
  return new Set(
    entries
      .filter((e) => EXCEPTION_LISTS.has(e.path) && e.oldMode === '100644' && e.newMode === '100644')
      .filter((e) => {
        const [before, after] = [blobText(root, e.oldSha), blobText(root, e.newSha)]
        return before !== null && after !== null && onlyTightens(before, after)
      })
      .map((e) => e.path),
  )
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
}

export function rulesAt(root, ref, fallbackRef) {
  for (const r of [ref, fallbackRef].filter(Boolean)) {
    try {
      git(root, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`])
    } catch {
      throw new Error(`${r} is not a commit here.`)
    }
  }
  for (const r of [ref, fallbackRef].filter(Boolean)) {
    let text
    try {
      text = git(root, ['show', `${r}:${RULES_FILE}`])
    } catch {
      continue
    }
    return { rules: parseRules(text, `${RULES_FILE} at ${r}`), from: r }
  }
  return null
}

export function changedEntries(root, base, head) {
  const fork = git(root, ['merge-base', base, head]).trim()
  const parts = git(root, ['diff', '--raw', '--no-renames', '--no-abbrev', '--ignore-submodules=none', '-z', fork, head]).split('\0')
  const out = []
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i].startsWith(':')) continue
    const [oldMode, newMode, oldSha, newSha] = parts[i].slice(1).split(' ')
    out.push({ path: parts[i + 1], oldMode, newMode, oldSha, newSha })
    i += 1
  }
  return out
}

export function changedFiles(root, base, head) {
  return changedEntries(root, base, head).map((e) => e.path)
}

const PLAIN_FILES = [MODES.executable, '100644']

function newTestPaths(root, entries, rules) {
  const judged = entries.filter((e) => e.oldMode === MODES.absent && PLAIN_FILES.includes(e.newMode) && TEST_FILE.test(e.path) && rank(tierOfFile(e.path, rules).tier) > rank(NEW_TEST_TIER))
  const ts = judged.length ? typescriptAt(root) : null
  if (!ts) return new Set()
  return new Set(
    judged
      .filter((e) => {
        const after = blobText(root, e.newSha)
        return after !== null && plainNewTest(e.path, after, ts)
      })
      .map((e) => e.path),
  )
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

function blobText(root, sha) {
  const bytes = execFileSync('git', ['cat-file', 'blob', sha], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  try {
    return utf8.decode(bytes)
  } catch {
    return null
  }
}

export function tierOfChange({ root, base, head, rulesRef = base }) {
  const found = rulesAt(root, rulesRef, head)
  if (!found) return unjudged(`no ${RULES_FILE} at ${rulesRef} or ${head}`)
  const entries = changedEntries(root, base, head)
  const result = classify(
    entries.map((e) => e.path),
    found.rules,
    new Map(entries.map((e) => [e.path, e])),
    newTestPaths(root, entries, found.rules),
    tightenedPaths(root, entries),
  )
  return { ...result, rulesFrom: found.from, line: tierLine(result, found.rules), text: report(result, found.rules) }
}

export function parseArgs(argv) {
  const o = { base: 'origin/main', head: 'HEAD', json: false, paths: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') {
      o.paths = argv.slice(i + 1)
      break
    }
    if (a === '--json') o.json = true
    else if (a === '--base' || a === '--head') {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${a} needs a ref.`)
      o[a.slice(2)] = argv[++i]
    } else throw new Error(`Unknown argument ${a}. Usage: pnpm tier [--base <ref>] [--head <ref>] [--json] [-- <path>...]`)
  }
  return o
}

function main() {
  let o
  try {
    o = parseArgs(process.argv.slice(2))
  } catch (e) {
    console.error(`tier: ${e.message}`)
    process.exitCode = 2
    return
  }
  let r
  try {
    const root = resolve(git(process.cwd(), ['rev-parse', '--show-toplevel']).trim())
    if (o.paths) {
      const rules = parseRules(readFileSync(join(root, RULES_FILE), 'utf8'))
      const result = classify(o.paths, rules)
      r = { ...result, rulesFrom: 'the working tree', line: tierLine(result, rules), text: report(result, rules) }
    } else r = tierOfChange({ root, base: o.base, head: o.head })
  } catch (e) {
    r = unjudged(`the change could not be judged: ${String(e.message).trim()}`)
    process.exitCode = 2
  }
  if (o.json) process.stdout.write(`${JSON.stringify({ tier: r.tier, line: r.line, because: r.because, counts: r.counts, code: (r.files ?? []).map((f) => f.path).filter(isCode), rulesFrom: r.rulesFrom, ...(r.unjudged ? { unjudged: r.unjudged } : {}) })}\n`)
  else console.log(r.rulesFrom ? `${r.text}\n(rules: ${RULES_FILE} from ${r.rulesFrom})` : r.text)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
