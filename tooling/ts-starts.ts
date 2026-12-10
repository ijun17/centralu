/**
 * The TypeScript files a test or a test helper starts by its path as a process of its own (`node --import tsx main.ts`, an
 * inline `-e` script importing a `.ts` file, `execFile(..., ['x.test.ts'])`), read from its source (#2740 review). A batch's
 * OS test selection (tooling/os-tests.ts --reaching) follows imports only, so a test that starts a file reaches that file
 * and everything it imports through this edge instead; tooling/os-layer.test.ts fails on a start this cannot resolve to a
 * file of the repository unless TS_STARTS_BY_HAND (tooling/os-layer.js) names it, so the edges cannot drift from the code.
 *
 * A call is a start when it is `spawn`, `spawnSync`, `execFile`, `execFileSync`, `execSync`, `fork`, `execa` or `execaNode`
 * (or a bare `exec`; `x.exec` is a regular expression's) and its arguments hold `tsx` or a `.ts`/`.tsx` path. Its paths are
 * the `.ts`/`.tsx` strings in its arguments, in the constants of the same file they name, and in the template text of an
 * inline script, each taken relative to the file, then to the repository's root, whichever is a file.
 */
import { posix } from 'node:path'
import ts from 'typescript'

/** One start of a call: the line, and the files it starts (none when no path in it is a file of the repository) */
export type TsStart = { line: number; text: string; files: string[] }

const CALLS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'execSync', 'fork', 'execa', 'execaNode'])
/** The programs that run a script: a call that names another as its first argument (`git`) starts no TypeScript */
const RUNNERS = new Set(['node', 'tsx', 'pnpm', 'npx', 'vite-node', 'vitest'])
const TS_PATH = /[\w@./-]*\.[cm]?tsx?(?![\w.])/g

/** Whether a repository path is a test or a test helper: the files whose starts are read */
export const startsTests = (file: string): boolean => /\.(test|test-helpers)\.(ts|tsx|mts)$/.test(file) && !file.startsWith('e2e/')

/**
 * The starts in `file` (a repository path). `files` are the repository's paths and `read` a file's text: a path a start
 * holds is resolved against them, and a name it imports from a module of the repository is read there.
 */
export function tsStarts(file: string, files: readonly string[], read: (path: string) => string): TsStart[] {
  const known = new Set(files)
  const parsed = new Map<string, { sf: ts.SourceFile; names: Map<string, ts.Node>; imports: Map<string, string> }>()
  /** A module's declarations by name (constants, functions) and the names it imports, by the module they come from */
  const parse = (path: string) => {
    const got = parsed.get(path)
    if (got) return got
    const sf = ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true)
    const names = new Map<string, ts.Node>()
    const imports = new Map<string, string>()
    const collect = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) names.set(node.name.text, node.initializer)
      if (ts.isFunctionDeclaration(node) && node.name && node.body) names.set(node.name.text, node.body)
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith('.')) {
        const from = posix.normalize(posix.join(posix.dirname(path), node.moduleSpecifier.text.replace(/\.js$/, '.ts')))
        for (const el of node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings) ? node.importClause.namedBindings.elements : []) imports.set(el.name.text, from)
      }
      ts.forEachChild(node, collect)
    }
    collect(sf)
    const entry = { sf, names, imports }
    parsed.set(path, entry)
    return entry
  }
  /** The strings `node` holds, each with the module it is written in: through the names it uses, the text written to them, and imports */
  const texts = (node: ts.Node, path: string, seen: Set<string>): { text: string; from: string }[] => {
    const mod = parse(path)
    const out: { text: string; from: string }[] = []
    const walk = (x: ts.Node): void => {
      if (ts.isStringLiteralLike(x) || ts.isTemplateHead(x) || ts.isTemplateMiddle(x) || ts.isTemplateTail(x)) out.push({ text: x.text, from: path })
      if (ts.isIdentifier(x) && !seen.has(`${path}#${x.text}`)) {
        seen.add(`${path}#${x.text}`)
        const own = mod.names.get(x.text)
        if (own) out.push(...texts(own, path, seen))
        // A script the file writes before it starts it: what it writes there
        for (const w of writes(mod.sf, x.text)) out.push(...texts(w, path, seen))
        const from = mod.imports.get(x.text)
        if (from && known.has(from)) {
          const there = parse(from).names.get(x.text)
          if (there) out.push(...texts(there, from, seen))
        }
      }
      ts.forEachChild(x, walk)
    }
    walk(node)
    return out
  }
  const resolve = (path: string, from: string): string | null => {
    const clean = path.replace(/^file:\/\//, '')
    for (const candidate of [posix.normalize(posix.join(posix.dirname(from), clean)), posix.normalize(clean)]) if (known.has(candidate)) return candidate
    // A path built from parts (`join(import.meta.dirname, '..', 'scripts', 'worktree.mts')`): the one file it can end
    const ending = files.filter((f) => f.endsWith(`/${clean}`))
    return ending.length === 1 ? (ending[0] ?? null) : null
  }
  const { sf } = parse(file)
  const starts: TsStart[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
      const program = node.arguments[0]
      const runs = !program || !ts.isStringLiteral(program) || RUNNERS.has(program.text)
      if (runs && (CALLS.has(name) || (name === 'exec' && ts.isIdentifier(callee)))) {
        const found = node.arguments.flatMap((a) => texts(a, file, new Set()))
        const paths = found.flatMap(({ text, from }) => (text.match(TS_PATH) ?? []).filter((p) => !p.endsWith('.d.ts')).map((p) => ({ p, from })))
        if (found.some(({ text }) => text === 'tsx') || paths.length) {
          const resolved = [...new Set(paths.map(({ p, from }) => resolve(p, from)).filter((f): f is string => f !== null))].sort()
          starts.push({ line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.getText().slice(0, 120), files: resolved })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return starts
}

/** The text arguments of each `writeFileSync(<name>, text)` in `sf` */
function writes(sf: ts.SourceFile, name: string): ts.Node[] {
  const out: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /writeFile(Sync)?$/.test(node.expression.getText()) && node.arguments[0]?.getText() === name && node.arguments[1]) out.push(node.arguments[1])
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}
