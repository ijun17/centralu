/**
 * tooling/module-move.ts on a small git repository laid out like this one: what it moves, every kind of path it fixes, what it
 * stops and names, the two invariants (review tier, OS-test shard), and `--check` rebuilding a move commit.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { applyMove, checkMove, planMove } from './module-move.js'
import { formatDurations } from './os-tests.js'

const MODULES = pathToFileURL(join(import.meta.dirname, 'modules.js')).href
const H = 'packages/agent-host/src'
let repo = ''
afterEach(() => rmSync(repo, { recursive: true, force: true }))

const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' })
const read = (path: string) => readFileSync(join(repo, path), 'utf8')

const tiers = (deep: string[]) =>
  JSON.stringify({ tiers: ['auto', 'light', 'deep', 'person'], fallback: 'light', rules: [{ id: 'trust', tier: 'deep', paths: deep, why: 'the boundary' }] }, null, 2)

/** The same test times on every OS */
const everyOs = (times: Record<string, number>) => ({ windows: times, macos: times, linux: times })

/** Module `k` (home src/k/) with a.ts and old/b.ts still outside it; c.ts, its test and the data stay */
function plant(over: Record<string, string> = {}): void {
  repo = mkdtempSync(join(tmpdir(), 'module-move-'))
  const files: Record<string, string> = {
    'tooling/modules.js': `import { HOST, moduleMap } from '${MODULES}'\nexport { HOST }\nexport const MAP = moduleMap({ modules: [\n  { id: 'k', home: 'src/k/', files: ['src/a.ts', 'src/old/b.ts'] },\n  { id: 'rest', home: 'src/' },\n] })\n`,
    'tooling/os-layer.js': "export const PLATFORM_MODULES = ['packages/agent-host/src/c.ts']\n",
    'tooling/guards.js': "const HOST_SRC = 'packages/agent-host/src'\nexport const IGNORED = [`${HOST_SRC}/old/b.ts`, `${HOST}/old/b.ts`]\n",
    'tooling/dependency-cruiser.cjs': "module.exports = { forbidden: [{ name: 'some-rule', from: { path: '^packages/agent-host/src/c\\\\.ts$' }, to: {} }] }\n",
    'tooling/os-allowlist.txt': `# header\n${H}/c.ts\n${H}/n.ts\n${H}/old/b.ts\n`,
    '.centralu/tiers.json': tiers([`${H}/{a,c}.ts`]),
    '.github/workflows/build.yml': `jobs:\n  os:\n    steps:\n      - run: >-\n          pnpm exec vitest run --shard=1/2\n          ${H}/old/\n          tooling/x\n`,
    'docs/x.md': `The rule lives in \`${H}/a.ts\` and \`${H}/old/b.test.ts\`.\n`,
    'tooling/eslint-guards.js': "export const COMMENTS_SWEPT_HOST_FOLDERS = ['old']\nexport const COMMENTS_UNSWEPT_HOST_FOLDERS = []\n",
    'tooling/test-durations.json': formatDurations(everyOs({ [`${H}/c.test.ts`]: 1, [`${H}/m.test.ts`]: 2, [`${H}/old/b.test.ts`]: 3 }), 'a run'),
    [`${H}/a.ts`]: "import { b } from './old/b.js'\nexport const data = new URL('./data.json', import.meta.url)\nexport const a = b\n",
    [`${H}/old/b.ts`]: 'export const b = 1\n',
    [`${H}/old/b.test.ts`]: "import { b } from './b.js'\nimport { c } from '../c.js'\nexport const t = [b, c]\n",
    [`${H}/c.ts`]: "import { a } from './a.js'\nexport const c = a\n",
    [`${H}/c.test.ts`]: "import { c } from './c'\nexport const t = c\n",
    [`${H}/data.json`]: '{}\n',
    ...over,
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  git('init', '-q')
  git('add', '-A')
  git('commit', '-qm', 'start')
}

describe('module-move', () => {
  it("moves the module's files and their tests home, and fixes every path to them", async () => {
    plant()
    const plan = await planMove(repo, ['k'])
    expect(plan.problems).toEqual([])
    expect(Object.fromEntries(plan.renames)).toEqual({ [`${H}/a.ts`]: `${H}/k/a.ts`, [`${H}/old/b.ts`]: `${H}/k/b.ts`, [`${H}/old/b.test.ts`]: `${H}/k/b.test.ts` })
    applyMove(repo, plan)
    // Imports both ways, a URL string out of a moved file, a specifier without an extension left alone when nothing moved under it
    expect(read(`${H}/k/a.ts`)).toBe("import { b } from './b.js'\nexport const data = new URL('../data.json', import.meta.url)\nexport const a = b\n")
    expect(read(`${H}/k/b.test.ts`)).toBe("import { b } from './b.js'\nimport { c } from '../c.js'\nexport const t = [b, c]\n")
    expect(read(`${H}/c.ts`)).toBe("import { a } from './k/a.js'\nexport const c = a\n")
    expect(read(`${H}/c.test.ts`)).toBe("import { c } from './c'\nexport const t = c\n")
    // A path list kept sorted, a document, the module list, a tiers.json glob, the shard's folder
    expect(read('tooling/os-allowlist.txt')).toBe(`# header\n${H}/c.ts\n${H}/k/b.ts\n${H}/n.ts\n`)
    expect(read('docs/x.md')).toBe(`The rule lives in \`${H}/k/a.ts\` and \`${H}/k/b.test.ts\`.\n`)
    // A path written from a constant that names the host's source folder, and none other
    expect(read('tooling/guards.js')).toContain("[`${HOST_SRC}/k/b.ts`, `${HOST}/old/b.ts`]")
    expect(read('tooling/modules.js')).toContain("  { id: 'k', home: 'src/k/' },\n")
    expect(JSON.parse(read('.centralu/tiers.json')).rules[0].paths).toEqual([`${H}/c.ts`, `${H}/k/a.ts`])
    expect(read('.github/workflows/build.yml')).toContain(`          ${H}/old/\n          tooling/x\n          ${H}/k/b.test\n`)
    // The test times kept sorted as their writer leaves them; the folder the move made is read by guard/comments as its source
    // was, and the folder it emptied leaves the list
    expect(read('tooling/test-durations.json')).toBe(formatDurations(everyOs({ [`${H}/c.test.ts`]: 1, [`${H}/k/b.test.ts`]: 3, [`${H}/m.test.ts`]: 2 }), 'a run'))
    expect(read('tooling/eslint-guards.js')).toContain("COMMENTS_SWEPT_HOST_FOLDERS = ['k']")
    // All of it staged, nothing left in the working tree
    expect(git('status', '--porcelain').split('\n').filter((l) => l !== '' && l[1] !== ' ')).toEqual([])
  })

  it('leaves the folders guard/comments reads as they are when the move makes and empties none, swept or not', async () => {
    for (const lists of ["['k', 'old']\nexport const COMMENTS_UNSWEPT_HOST_FOLDERS = []", "['old']\nexport const COMMENTS_UNSWEPT_HOST_FOLDERS = ['k']"]) {
      const text = `export const COMMENTS_SWEPT_HOST_FOLDERS = ${lists}\n`
      // old/ keeps a file, so the move empties no folder
      plant({ 'tooling/eslint-guards.js': text, [`${H}/old/stays.ts`]: 'export const s = 1\n' })
      expect((await planMove(repo, ['k'])).writes.get('tooling/eslint-guards.js')).toBeUndefined()
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('leaves a rule the module map makes, whose paths the cruise makes again after the move', async () => {
    plant({ 'tooling/dependency-cruiser.cjs': "module.exports = { forbidden: [{ name: 'remote-through-link-port', from: { path: '^packages/agent-host/src/a\\\\.ts$' }, to: {} }] }\n" })
    expect((await planMove(repo, ['k'])).problems).toEqual([])
  })

  it('lets a moved file leave the platform modules, and says so; one that would enter them stops', async () => {
    plant({ 'tooling/os-layer.js': `export const PLATFORM_MODULES = ['${H}/*.ts']\n` })
    const leaving = await planMove(repo, ['k'])
    expect(leaving.problems).toEqual([])
    expect(leaving.covered).toEqual([`tooling/os-layer.js PLATFORM_MODULES: ${H}/*.ts no longer matches ${H}/k/a.ts: it leaves the permission, which local/platform-checks judges there`])
    rmSync(repo, { recursive: true, force: true })
    plant({ 'tooling/os-layer.js': `export const PLATFORM_MODULES = ['${H}/k/**']\n` })
    expect((await planMove(repo, ['k'])).problems).toContain(`tooling/os-layer.js PLATFORM_MODULES: ${H}/k/** did not match ${H}/a.ts, and matches ${H}/k/a.ts`)
  })

  it('stops and names a folder pattern it cannot fix, an OS-layer glob or a dependency-cruiser regex', async () => {
    plant({
      'tooling/os-layer.js': `export const OS_GLOBS = ['${H}/*.ts']\n`,
      'tooling/dependency-cruiser.cjs': "module.exports = { forbidden: [{ name: 'some-rule', from: { path: '^packages/agent-host/src/[ac]\\\\.ts$' }, to: {} }] }\n",
    })
    expect((await planMove(repo, ['k'])).problems).toEqual([
      `tooling/os-layer.js OS_GLOBS: ${H}/*.ts matched ${H}/a.ts, and does not match ${H}/k/a.ts`,
      `tooling/dependency-cruiser.cjs some-rule: ^packages/agent-host/src/[ac]\\.ts$ matched ${H}/a.ts, and does not match ${H}/k/a.ts`,
    ])
  })

  it("moves a file a rule's `to` side now matches when nothing its `from` side imports it, and names each such file", async () => {
    plant({ 'tooling/dependency-cruiser.cjs': "module.exports = { forbidden: [{ name: 'guest', from: { path: '^packages/agent-host/src/z\\\\.ts$' }, to: { path: '^packages/agent-host/src/k/' } }] }\n" })
    const plan = await planMove(repo, ['k'])
    expect(plan.problems).toEqual([])
    expect(plan.covered).toEqual(
      [`${H}/k/a.ts`, `${H}/k/b.test.ts`, `${H}/k/b.ts`].map((f) => `tooling/dependency-cruiser.cjs guest: ^packages/agent-host/src/k/ now matches ${f}, which nothing its from side matches imports`),
    )
  })

  it("stops for a rule whose sides say more than path and pathNot, which it cannot judge", async () => {
    for (const to of ["{ path: '^packages/agent-host/src/k/', dependencyTypes: ['local'] }", "{ path: '^packages/agent-host/src/k/', reachable: true }"]) {
      plant({ 'tooling/dependency-cruiser.cjs': `module.exports = { forbidden: [{ name: 'guest', from: { path: '^packages/agent-host/src/z\\\\.ts$' }, to: ${to} }] }\n` })
      const plan = await planMove(repo, ['k'])
      expect(plan.covered).toEqual([])
      expect(plan.problems).toContain(`tooling/dependency-cruiser.cjs guest: ^packages/agent-host/src/k/ did not match ${H}/a.ts, and matches ${H}/k/a.ts`)
    }
  })

  it("stops when a file the rule's `from` side matches imports a file its `to` side now matches, naming the importer", async () => {
    plant({ 'tooling/dependency-cruiser.cjs': "module.exports = { forbidden: [{ name: 'guest', from: { path: '^packages/agent-host/src/c\\\\.ts$' }, to: { path: '^packages/agent-host/src/k/' } }] }\n" })
    const plan = await planMove(repo, ['k'])
    expect(plan.problems).toEqual([`tooling/dependency-cruiser.cjs guest: ^packages/agent-host/src/k/ did not match ${H}/a.ts, and matches ${H}/k/a.ts, which ${H}/c.ts imports`])
    expect(plan.covered).toEqual([`${H}/k/b.test.ts`, `${H}/k/b.ts`].map((f) => `tooling/dependency-cruiser.cjs guest: ^packages/agent-host/src/k/ now matches ${f}, which nothing its from side matches imports`))
  })

  it("stops when a file's review tier would change: a folder glob the moved file leaves", async () => {
    plant({ '.centralu/tiers.json': tiers([`${H}/old/**`]) })
    expect((await planMove(repo, ['k'])).problems).toEqual([`.centralu/tiers.json: ${H}/k/b.test.ts would be light, not deep`, `.centralu/tiers.json: ${H}/k/b.ts would be light, not deep`])
  })

  it('stops when the OS-test shard would pick a test it did not', async () => {
    plant({ [`${H}/a.test.ts`]: "import { a } from './a.js'\nexport const t = a\n", '.github/workflows/build.yml': `      - run: >-\n          pnpm exec vitest run --shard=1/2\n          ${H}/k/\n` })
    expect((await planMove(repo, ['k'])).problems).toEqual([
      `.github/workflows/build.yml: the OS-test shard would also pick ${H}/k/a.test.ts`,
      `.github/workflows/build.yml: the OS-test shard would also pick ${H}/k/b.test.ts`,
    ])
  })

  it('stops when two files would take one name, and leaves that file where it is', async () => {
    plant({ [`${H}/k/a.ts`]: 'export const other = 1\n' })
    const plan = await planMove(repo, ['k'])
    expect(plan.problems).toContain(`${H}/k/a.ts: two files would have this name`)
    expect([...plan.renames.keys()]).toEqual([`${H}/old/b.test.ts`, `${H}/old/b.ts`])
  })
})

describe('module-move --check', () => {
  it('passes the commit the script made and names the file of a line fixed by hand', async () => {
    plant()
    applyMove(repo, await planMove(repo, ['k']))
    git('commit', '-qm', 'move\n\nMove: k')
    expect(await checkMove(repo)).toEqual({ ids: ['k'], differ: [], problems: [], covered: [] })
    writeFileSync(join(repo, `${H}/c.ts`), "import { a } from './k/a.js' // by hand\nexport const c = a\n")
    git('commit', '-qam', 'move again\n\nMove: k', '--amend')
    expect((await checkMove(repo)).differ).toEqual([`${H}/c.ts`])
  })

  it('says again what the move let a rule newly cover', async () => {
    plant({ 'tooling/dependency-cruiser.cjs': "module.exports = { forbidden: [{ name: 'guest', from: { path: '^packages/agent-host/src/z\\\\.ts$' }, to: { path: '^packages/agent-host/src/k/' } }] }\n" })
    applyMove(repo, await planMove(repo, ['k']))
    git('commit', '-qm', 'move\n\nMove: k')
    expect((await checkMove(repo)).covered).toEqual([`${H}/k/a.ts`, `${H}/k/b.test.ts`, `${H}/k/b.ts`].map((f) => `tooling/dependency-cruiser.cjs guest: ^packages/agent-host/src/k/ now matches ${f}, which nothing its from side matches imports`))
  })

  it('refuses a commit with no Move: trailer', async () => {
    plant()
    expect((await checkMove(repo)).problems).toEqual(['HEAD has no Move: trailer'])
  })
})
