import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error — a plain .mjs script, so pre-pr and the board can run it with Node alone
import { classify, globNames, globToRegExp, parseArgs, parseRules, RULES_FILE, subjectsOf, tierLine, tierOfChange, tierOfLabels } from '../scripts/tier.mjs'

/**
 * Risk tiers by path (#1259 step 2): the repository's own .centralu/tiers.json on representative
 * changes. Each case names the rule it stands on, and is checked to come out otherwise without that
 * rule, so no case passes by the fallback alone.
 */

type Rule = { id: string; tier: string }
type Rules = { fallback: string; rules: Rule[] }
type Result = { tier: string; files: { path: string; tier: string; rules: string[] }[]; because: { path: string; rules: string[] }[]; counts: Record<string, number> }

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RULES: Rules = parseRules(readFileSync(join(ROOT, RULES_FILE), 'utf8'))
const without = (id: string): Rules => ({ ...RULES, rules: RULES.rules.filter((r) => r.id !== id) })
const tierOf = (paths: string[], rules = RULES): Result => classify(paths, rules)

/** `rule`: the rule the case stands on; null when it is light because no rule matches */
const CASES: { name: string; paths: string[]; tier: string; rule: string | null; because?: string[] }[] = [
  { name: 'documents only', paths: ['docs/apps/README.md', 'README.md', 'docs/generated/schema.md'], tier: 'auto', rule: 'docs' },
  { name: 'a document in a docs/security-boundaries/ folder', paths: ['docs/security-boundaries/keeper.md'], tier: 'deep', rule: 'security-doc' },
  { name: 'docs with a security-boundaries document among them', paths: ['docs/apps/README.md', 'docs/security-boundaries/keeper.md'], tier: 'deep', rule: 'security-doc', because: ['docs/security-boundaries/keeper.md'] },
  {
    name: 'fixture data only',
    paths: ['packages/agent-host/src/adapters/surface-fixtures/claude-2.1.302-help.txt', 'packages/agent-host/src/dev-services/store-fixtures/v1.sql', 'packages/agent-host/src/dev-services/store-migrations.golden.json'],
    tier: 'auto',
    rule: 'fixture-data',
  },
  {
    name: 'tests of ordinary code, scenarios and fixture code',
    paths: ['packages/agent-host/src/sessions/manager.test.ts', 'packages/ui/src/features/inbox/Inbox.test.tsx', 'e2e/control-grid.spec.ts', 'e2e/fixtures/control.ts', 'e2e/ux/core.task.ts', 'packages/agent-host/src/fake-exe.test-helpers.ts', 'packages/agent-host/src/apps/external/test-fixtures/app.mjs'],
    tier: 'light',
    rule: null,
  },
  { name: 'UI icons and fonts', paths: ['packages/ui/src/assets/file-icons/file_type_text.svg', 'packages/ui/src/assets/fonts/x.woff2'], tier: 'auto', rule: 'ui-assets' },
  { name: 'global CSS, which can hide a card', paths: ['packages/ui/src/styles/index.css'], tier: 'light', rule: null },
  {
    name: 'code, scripts and styles where auto files sit (a test vitest would run, a script, CSS), which no auto rule lists',
    paths: ['packages/ui/src/assets/evil.test.ts', 'packages/ui/src/assets/evil.ts', 'packages/ui/src/assets/x.css', 'docs/spikes/x.mjs', 'docs/run.sh', 'docs/run.ps1', 'docs/page.html'],
    tier: 'light',
    rule: null,
  },
  {
    name: 'tests next to deep files, which guard them',
    paths: ['packages/agent-host/src/sessions/app-access.test.ts', 'packages/agent-host/src/sessions/project-consents.test.ts', 'packages/agent-host/src/dev-services/path-guard.test.ts', 'packages/agent-host/src/apps/external/capabilities.test.ts'],
    tier: 'deep',
    rule: 'trust',
  },
  { name: 'signed content checking\'s tests and their data', paths: ['apps/desktop/content-verify/tests/copy.rs', 'apps/desktop/content-verify/tests/fixtures/paths.json'], tier: 'deep', rule: 'release' },
  { name: 'repository-wide guards', paths: ['tooling/test-timing.test.ts', 'tooling/rpc-recovery.test.ts', 'tooling/build-workflow.test.ts', 'tooling/desktop-permissions.test.ts', 'tooling/test-timing.ts'], tier: 'deep', rule: 'guards' },
  { name: 'what CI runs the UI scenarios with', paths: ['e2e/playwright.config.ts', 'e2e/flaky-report.ts', 'e2e/ux/playwright.config.ts', 'e2e/ux/baseline.json', 'scripts/e2e-web-server.mjs'], tier: 'deep', rule: 'e2e-harness' },
  { name: 'dependencies', paths: ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'packages/agent-host/package.json'], tier: 'deep', rule: 'dependencies' },
  {
    name: 'the board\'s merge and check decisions',
    paths: ['.centralu/apps/project-board/ci.mjs', '.centralu/apps/project-board/batch.mjs', '.centralu/apps/project-board/run-failure.mjs', '.centralu/apps/project-board/pre-pr.mjs', '.centralu/apps/project-board/contribute-tools.mjs', '.centralu/apps/project-board/project.json'],
    tier: 'deep',
    rule: 'ci',
  },
  { name: 'everything under .github', paths: ['.github/PULL_REQUEST_TEMPLATE.md', '.github/ISSUE_TEMPLATE/bug.md'], tier: 'deep', rule: 'ci' },
  { name: 'a store migration', paths: ['packages/agent-host/src/dev-services/store/migrations/v58.ts'], tier: 'deep', rule: 'store' },
  { name: 'a test under the store, which guards it', paths: ['packages/agent-host/src/dev-services/store/rows.test.ts'], tier: 'deep', rule: 'store' },
  { name: 'the store\'s entry', paths: ['packages/agent-host/src/dev-services/store.ts'], tier: 'deep', rule: 'store' },
  { name: 'the reader of stored values', paths: ['packages/agent-host/src/kernel/json.ts'], tier: 'deep', rule: 'stored-values' },
  { name: 'which tools a role has, and what it reads and acts on', paths: ['packages/agent-host/src/tools/roles.ts', 'packages/agent-host/src/tools/context.ts', 'packages/agent-host/src/tools/session-tools.ts'], tier: 'deep', rule: 'trust' },
  { name: 'Codex\'s launch trust', paths: ['packages/agent-host/src/adapters/codex/launch-config.ts'], tier: 'deep', rule: 'trust' },
  {
    name: 'the trust code split out of the session manager (#1143)',
    paths: ['packages/agent-host/src/sessions/assistant/assistant-slot.ts', 'packages/agent-host/src/sessions/session-settings.ts', 'packages/agent-host/src/sessions/cards/approval-rules.ts', 'packages/agent-host/src/sessions/launch-inputs.ts', 'packages/agent-host/src/projects/project-registry.ts', 'packages/agent-host/src/projects/workspace/project-files.ts'],
    tier: 'deep',
    rule: 'trust',
  },
  { name: 'the session manager\'s linked-machine side (#1143)', paths: ['packages/agent-host/src/sessions/remote/linked-host.ts'], tier: 'deep', rule: 'processes' },
  { name: 'the session layout and the tool registry (#1143)', paths: ['packages/agent-host/src/sessions/session-layout.ts', 'packages/agent-host/src/sessions/tool-registry.ts'], tier: 'light', rule: null },
  { name: 'the host\'s transport', paths: ['packages/agent-host/src/transport/http.ts'], tier: 'deep', rule: 'transport' },
  { name: 'the desktop capabilities', paths: ['apps/desktop/src-tauri/capabilities/default.json'], tier: 'deep', rule: 'desktop-permissions' },
  { name: 'a linked machine\'s tunnel', paths: ['packages/agent-host/src/links/tunnel.ts'], tier: 'deep', rule: 'processes' },
  { name: 'centralu serve', paths: ['packaging/npm/centralu/bin/serve-run.mjs'], tier: 'deep', rule: 'processes' },
  { name: 'the keeper', paths: ['apps/desktop/src-tauri/keeper/src/keeper/front_door.rs'], tier: 'deep', rule: 'processes' },
  { name: 'the host\'s start', paths: ['packages/agent-host/src/lifecycle/start.ts'], tier: 'deep', rule: 'processes' },
  { name: 'removing a worktree (#1875)', paths: ['packages/agent-host/src/dev-services/git-worktree.ts'], tier: 'deep', rule: 'deletion' },
  { name: 'emptying the trash (#1875)', paths: ['packages/agent-host/src/sessions/archive/session-trash.ts'], tier: 'deep', rule: 'deletion' },
  { name: 'restoring an app version', paths: ['packages/agent-host/src/apps/external/versions.ts'], tier: 'deep', rule: 'deletion' },
  { name: 'the delete most removals go through', paths: ['packages/agent-host/src/dev-services/data-folder.ts'], tier: 'deep', rule: 'deletion' },
  { name: 'an app project a failed start leaves', paths: ['packages/agent-host/src/sessions/app-sessions.ts'], tier: 'deep', rule: 'deletion' },
  { name: 'the leftovers of a carried app folder', paths: ['packages/agent-host/src/apps/external/carry.ts'], tier: 'deep', rule: 'deletion' },
  { name: 'app secrets', paths: ['packages/agent-host/src/apps/external/secrets.ts'], tier: 'deep', rule: 'trust' },
  { name: 'the desktop shell\'s install', paths: ['apps/desktop/src-tauri/src/shell/install.rs'], tier: 'deep', rule: 'processes' },
  { name: 'a release script', paths: ['scripts/release-npm.mts'], tier: 'deep', rule: 'release' },
  { name: 'signed content checking', paths: ['apps/desktop/content-verify/src/lib.rs'], tier: 'deep', rule: 'release' },
  { name: 'the merge queue', paths: ['.centralu/apps/project-board/queue-driver.mjs'], tier: 'deep', rule: 'ci' },
  { name: 'the code that reads the tier rules', paths: ['scripts/tier.mjs'], tier: 'deep', rule: 'tier-rules' },
  { name: 'the protocol', paths: ['packages/protocol/src/entities.ts'], tier: 'deep', rule: 'protocol' },
  { name: 'the shared helpers', paths: ['packages/common/src/pending-requests.ts'], tier: 'deep', rule: 'common' },
  { name: 'a protocol test', paths: ['packages/protocol/src/app-id.test.ts'], tier: 'deep', rule: 'protocol' },
  { name: 'a workflow', paths: ['.github/workflows/build.yml'], tier: 'deep', rule: 'ci' },
  { name: 'what CI skips', paths: ['.github/scripts/ci-changes.mjs'], tier: 'deep', rule: 'ci' },
  { name: 'the tier rules', paths: ['.centralu/tiers.json'], tier: 'deep', rule: 'tier-rules' },
  {
    name: 'a mixed change: docs, a test, ordinary logic',
    paths: ['docs/apps/README.md', 'packages/ui/src/app/labelClock.test.ts', 'packages/ui/src/app/labelClock.ts', 'packages/ui/src/styles/index.css'],
    tier: 'light',
    rule: 'docs',
    because: ['packages/ui/src/app/labelClock.test.ts', 'packages/ui/src/app/labelClock.ts', 'packages/ui/src/styles/index.css'],
  },
  {
    name: 'a mixed change reaching the protocol',
    paths: ['docs/apps/README.md', 'packages/agent-host/src/rpc.ts', 'packages/protocol/src/brand.ts', 'packages/agent-host/src/rpc.test.ts'],
    tier: 'deep',
    rule: 'protocol',
    because: ['packages/protocol/src/brand.ts'],
  },
]

describe('the repository\'s tier rules', () => {
  it.each(CASES)('$name is $tier', ({ paths, tier, because }) => {
    const r = tierOf(paths)
    expect(r.tier).toBe(tier)
    if (because) expect(r.because.map((f) => f.path)).toEqual(because)
  })

  it.each(CASES.filter((c) => c.rule))('$name stands on the $rule rule', ({ paths, tier, rule }) => {
    expect(RULES.rules.map((r) => r.id)).toContain(rule)
    // A mixed light change stands on its auto rules too: without docs, docs/apps/README.md is light like the logic
    const r = tierOf(paths, without(rule!))
    // The rule is among those the case's tier stands on with every rule there
    expect(tierOf(paths).files.flatMap((f) => f.rules)).toContain(rule)
    if (tier === 'light') expect(r.files.find((f) => f.path === paths[0])!.tier).not.toBe(tierOf(paths).files[0]!.tier)
    else expect(r.tier).not.toBe(tier)
  })

  it('leaves ordinary logic and copy inside .tsx light, and says no rule matched', () => {
    const r = tierOf(['packages/ui/src/components/TextField.tsx', 'packages/agent-host/src/sessions/manager.ts', 'AGENTS.md'])
    expect(r.tier).toBe('light')
    expect(r.files.every((f) => f.rules.length === 0)).toBe(true)
  })

  it('lets only the harmless kinds an auto rule lists be auto: code, scripts, binaries, build files and anything unknown are light', () => {
    const auto = RULES.rules.filter((r) => r.tier === 'auto').map((r) => r.id)
    const exts = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'sh', 'ps1', 'bat', 'cmd', 'vbs', 'py', 'rs', 'exe', 'dll', 'so', 'jar', 'css', 'scss', 'html', 'mdx', 'snap', 'BAT', 'Ps1', 'CSS', 'Exe']
    // What a denylist kept missing (#1259 review): Windows and macOS executables, notebooks, compiled code, build files
    const missed = ['com', 'scr', 'cpl', 'vbe', 'jse', 'ws', 'psd1', 'ps1xml', 'reg', 'lnk', 'url', 'inf', 'msix', 'appx', 'command', 'applescript', 'scpt', 'desktop', 'class', 'pyc', 'ipynb', 'gradle', 'toml', 'swift.in', 'unknownkind']
    const places = ['docs/x', 'docs/spikes/x', 'README', 'packages/ui/src/assets/x', 'packages/ui/src/assets/fonts/x', 'packages/x/fixtures/x', 'packages/x/y-fixtures/x', 'packaging/npm/centralu/x']
    const files = [
      ...places.flatMap((p) => [...exts, ...missed].map((e) => `${p}.${e}`)),
      ...['docs', 'docs/spikes', 'packages/ui/src/assets', 'packages/x/fixtures'].flatMap((d) => ['Makefile', 'Dockerfile', 'run'].map((n) => `${d}/${n}`)),
    ]
    expect(tierOf(files).files.filter((f) => f.tier === 'auto').map((f) => f.path)).toEqual([])
    // The kinds they list stay auto, whatever the case
    const harmless = ['docs/a.md', 'docs/A.MD', 'docs/img/x.png', 'docs/notes.txt', 'docs/d.svg', 'packages/ui/src/assets/x.svg', 'packages/ui/src/assets/fonts/x.woff2', 'packages/ui/src/assets/fonts/OFL.txt', 'packages/x/fixtures/a.json', 'packages/x/y-fixtures/b.sql', 'packages/x/fixtures/c.YAML']
    expect(tierOf(harmless).files.filter((f) => f.tier !== 'auto').map((f) => f.path)).toEqual([])
    expect(auto.length).toBeGreaterThan(0)
  })

  it('gives a test the tier of the file it tests, and says so', () => {
    const r = tierOf(['packages/agent-host/src/sessions/app-access.test.ts'])
    expect(r.files[0]).toEqual({ path: 'packages/agent-host/src/sessions/app-access.test.ts', tier: 'deep', rules: ['trust'], tests: 'packages/agent-host/src/sessions/app-access.ts' })
    expect(tierLine(r, RULES)).toBe('Tier: deep, from `packages/agent-host/src/sessions/app-access.test.ts` (trust, as the test of packages/agent-host/src/sessions/app-access.ts).')
    expect(subjectsOf('a/b.test.tsx').slice(0, 2)).toEqual(['a/b.tsx', 'a/b.ts'])
    expect(subjectsOf('e2e/grid.spec.ts')).toEqual([])
    expect(subjectsOf('a/b.test-helpers.ts')[0]).toBe('a/b.ts')
    expect(subjectsOf('k/server/tests.rs')).toEqual(['k/server/mod.rs', 'k/server.rs'])
    expect(subjectsOf('a/b.ts')).toEqual([])
    const rules = parseRules(JSON.stringify({ tiers: ['auto', 'light', 'deep', 'person'], fallback: 'light', rules: [{ id: 'k', tier: 'deep', paths: ['k/server/mod.rs'], why: 'k' }, { id: 'a', tier: 'auto', paths: ['a/**'], why: 'a' }] }))
    expect(classify(['k/server/tests.rs'], rules).tier).toBe('deep')
    // Never lower: a test of an auto file keeps its own tier
    expect(classify(['a/x.test.ts', 'b/x.test.ts'], rules).files.map((f: { tier: string }) => f.tier)).toEqual(['auto', 'light'])
  })

  it('takes a new declaration of bundle growth as light, and an edited or deleted one, or anything else new there, as deep (#1524)', () => {
    const entry = (path: string, oldMode: string, newMode: string) => [path, { path, oldMode, newMode }] as const
    const added = (path: string) => entry(path, '000000', '100644')
    const judge = (entries: (readonly [string, object])[], rules = RULES) => classify(entries.map(([p]) => p), rules, new Map(entries))
    const decl = 'tooling/bundle-growth/ui-fix.json'
    // A UI change that declares its growth keeps the UI's tier
    expect(judge([added(decl), entry('packages/ui/src/a.tsx', '100644', '100644')]).tier).toBe('light')
    expect(judge([added(decl)]).files[0]).toEqual({ path: decl, tier: 'light', rules: ['bundle-growth'] })
    expect(judge([entry(decl, '100644', '100644')]).tier).toBe('deep')
    expect(judge([entry(decl, '100644', '000000')]).tier).toBe('deep')
    expect(judge([added('tooling/bundle-growth/x.mjs'), added('tooling/bundle-growth/a/x.json'), added('tooling/x.json')]).counts).toEqual({ deep: 3 })
    // A bare path says nothing of being new
    expect(tierOf([decl]).tier).toBe('deep')
    // Each part stands on its own: without the exception guards holds it, and without the rule only a light fallback would
    const noException = { ...RULES, rules: RULES.rules.map((r) => (r.id === 'guards' ? { ...r, exceptAdded: [] } : r)) }
    expect(judge([added(decl)], noException).tier).toBe('deep')
    expect(judge([added(decl)], { ...RULES, fallback: 'deep' }).tier).toBe('light')
    expect(judge([added(decl)], { ...without('bundle-growth'), fallback: 'deep' }).tier).toBe('deep')
  })

  it('takes the lint allowlists as light, and what keeps them shrinking as deep (#1339)', () => {
    // Every conversion edits a list; the comparison with main's lists is what guards them
    expect(tierOf(['tooling/lint-allowlist/packages-core.txt']).tier).toBe('light')
    expect(tierOf(['tooling/lint-allowlist.ts']).tier).toBe('deep')
    expect(tierOf(['tooling/type-aware-lint.test.ts']).tier).toBe('deep')
    expect(tierOf(['tooling/lint.ts']).tier).toBe('deep')
    // Only the lists: code put in that folder is a guard like any other
    expect(tierOf(['tooling/lint-allowlist/read.ts']).tier).toBe('deep')
  })

  it('takes nothing changed as auto', () => {
    expect(tierOf([]).tier).toBe('auto')
    expect(tierLine(tierOf([]), RULES)).toBe('Tier: auto (no files changed).')
  })

  it('names in one line what put the change at its tier, and how many files fell elsewhere', () => {
    const r = tierOf(['docs/apps/README.md', 'packages/agent-host/src/rpc.ts', 'packages/protocol/src/brand.ts', 'packages/protocol/src/entities.ts'])
    expect(tierLine(r, RULES)).toBe('Tier: deep, from `packages/protocol/src/brand.ts` (protocol), `packages/protocol/src/entities.ts` (protocol); the other files: 1 auto, 1 light.')
    expect(tierLine(tierOf(['a.ts', 'b.ts', 'c.ts']), RULES, 2)).toBe('Tier: light, from `a.ts` (no rule matches: light), `b.ts` (no rule matches: light) and 1 more.')
    expect(tierLine(tierOf(['AGENTS.md']), RULES)).toBe('Tier: light, from `AGENTS.md` (no rule matches: light).')
  })

  it('matches every glob, and every name of its {a,b} lists, against a file in the repository, so a rename cannot drop a path silently', () => {
    const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
    const raw = JSON.parse(readFileSync(join(ROOT, RULES_FILE), 'utf8')) as { rules: { id: string; paths: string[]; except?: string[]; exceptAdded?: string[] }[] }
    const dead = raw.rules.flatMap((r) =>
      [...r.paths, ...(r.except ?? []), ...(r.exceptAdded ?? [])]
        .flatMap((g): string[] => globNames(g))
        .filter((g) => !files.some((f) => globToRegExp(g).test(f)))
        .map((g) => `${r.id}: ${g}`),
    )
    expect(dead).toEqual([])
  })
})

describe('the rules file and its globs', () => {
  const file = (rules: unknown[], over: Record<string, unknown> = {}) => JSON.stringify({ tiers: ['auto', 'light', 'deep', 'person'], fallback: 'light', rules, ...over })

  it('reads ** as whole folders, * and ? within one name, {a,b} as either', () => {
    const re = (g: string) => globToRegExp(g) as RegExp
    expect(re('docs/**').test('docs/a/b.md')).toBe(true)
    expect(re('docs/**').test('docsx/a.md')).toBe(false)
    expect(re('**/*.test.ts').test('a.test.ts')).toBe(true)
    expect(re('**/*.test.ts').test('a/b/c.test.ts')).toBe(true)
    expect(re('a/*.ts').test('a/b/c.ts')).toBe(false)
    expect(re('a/**/b.ts').test('a/b.ts')).toBe(true)
    expect(re('**/{fixtures,tests}/**').test('x/tests/y.rs')).toBe(true)
    expect(re('tauri*.conf.json').test('tauriXconf.json')).toBe(false)
    expect(() => globToRegExp('a**b')).toThrow('** stands only for whole folders')
  })

  it('spells out each {a,b} list of names as globs of its own, and keeps a list of kinds after a wildcard', () => {
    expect(globNames('a/{b,c}/{d,e}.ts')).toEqual(['a/b/d.ts', 'a/b/e.ts', 'a/c/d.ts', 'a/c/e.ts'])
    expect(globNames('docs/**/*.{md,txt}')).toEqual(['docs/**/*.{md,txt}'])
    expect(globNames('scripts/{a,b}-*.{mts,mjs}')).toEqual(['scripts/{a,b}-*.{mts,mjs}'])
    expect(globNames('a/{b,c}/*.{md,txt}')).toEqual(['a/b/*.{md,txt}', 'a/c/*.{md,txt}'])
  })

  it('takes a rule\'s exceptions out of it', () => {
    const rules = parseRules(file([{ id: 'docs', tier: 'auto', paths: ['docs/**'], except: ['docs/secret.md'], why: 'documents' }]))
    expect(classify(['docs/a.md'], rules).tier).toBe('auto')
    expect(classify(['docs/secret.md'], rules).tier).toBe('light')
    expect(() => parseRules(file([{ id: 'x', tier: 'deep', paths: ['a'], exceptAdded: 'a', why: 'w' }]))).toThrow('exceptAdded must be a list of globs')
  })

  it('matches a rule with ignoreCase whatever the case, and only that rule', () => {
    const rules = parseRules(file([{ id: 'code', tier: 'light', paths: ['**/*.{bat,css}'], ignoreCase: true, why: 'code' }, { id: 'docs', tier: 'auto', paths: ['docs/**'], why: 'documents' }]))
    expect(classify(['docs/a.BAT', 'docs/b.Css', 'docs/c.md', 'DOCS/d.md'], rules).files.map((f: { tier: string }) => f.tier)).toEqual(['light', 'light', 'auto', 'light'])
    expect(() => parseRules(file([{ id: 'x', tier: 'deep', paths: ['a'], ignoreCase: 'yes', why: 'w' }]))).toThrow('ignoreCase is true or false')
  })

  it('refuses a person rule, an unknown tier, a rule without its why, and two rules of one id', () => {
    expect(() => parseRules(file([{ id: 'x', tier: 'person', paths: ['a'], why: 'w' }]))).toThrow('person is set by hand, never by path')
    expect(() => parseRules(file([{ id: 'x', tier: 'huge', paths: ['a'], why: 'w' }]))).toThrow('no tier is called huge')
    expect(() => parseRules(file([{ id: 'x', tier: 'deep', paths: ['a'] }]))).toThrow('rule x needs its why')
    expect(() => parseRules(file([{ id: 'x', tier: 'deep', paths: ['a'], why: 'w' }, { id: 'x', tier: 'auto', paths: ['b'], why: 'w' }]))).toThrow('two rules are called x')
    expect(() => parseRules(file([], { fallback: 'person' }))).toThrow('fallback must be auto, light or deep')
  })
})

describe('a pull request\'s tier from its labels: the merge queue\'s hook', () => {
  it('takes the highest tier:<name> label, and deep without one: an unknown tier is never a lower one', () => {
    expect(tierOfLabels(['bug', 'tier:light'])).toBe('light')
    expect(tierOfLabels([{ name: 'tier:light' }, { name: 'tier:person' }])).toBe('person')
    expect(tierOfLabels(['tier:huge', 'bug'])).toBe('deep')
    expect(tierOfLabels([])).toBe('deep')
  })
})

describe('pnpm tier on a git repository', () => {
  const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', LC_ALL: 'C' }
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8', env: GIT_ENV }).trim()
  let repo = ''
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  const commit = (message: string) => {
    git('add', '-A')
    git('commit', '-q', '-m', message)
  }
  const rules = (tierOfSrc: string) => JSON.stringify({ tiers: ['auto', 'light', 'deep', 'person'], fallback: 'light', rules: [{ id: 'src', tier: tierOfSrc, paths: ['src/**'], why: 'the source' }] })

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'cc-tier-test-'))
    git('init', '-q', '-b', 'main')
    write(RULES_FILE, rules('deep'))
    write('src/a.ts', 'a\n')
    commit('main')
    git('checkout', '-q', '-b', 'top')
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('judges the change by the base\'s rules, so a change cannot loosen the rules that judge it', () => {
    write('src/a.ts', 'b\n')
    write(RULES_FILE, rules('auto'))
    commit('loosen')
    const r = tierOfChange({ root: repo, base: 'main', head: 'top' })
    expect(r.tier).toBe('deep')
    expect(r.rulesFrom).toBe('main')
    expect(r.because.map((f: { path: string }) => f.path)).toEqual(['src/a.ts'])
  })

  it('counts a deleted file, and only what the head adds over where it left the base', () => {
    git('rm', '-q', 'src/a.ts')
    commit('delete')
    git('checkout', '-q', 'main')
    write('src/b.ts', 'b\n')
    commit('main moves on')
    expect(tierOfChange({ root: repo, base: 'main', head: 'top' }).files.map((f: { path: string }) => f.path)).toEqual(['src/a.ts'])
  })

  it('leaves a file out of a rule by exceptAdded only when the head adds it, renamed or not', () => {
    const growth = { id: 'growth', tier: 'light', paths: ['tooling/growth/*.json'], why: 'new data' }
    write(RULES_FILE, JSON.stringify({ tiers: ['auto', 'light', 'deep', 'person'], fallback: 'light', rules: [growth, { id: 'guards', tier: 'deep', paths: ['tooling/**'], exceptAdded: ['tooling/growth/*.json'], why: 'guards' }] }))
    write('tooling/growth/old.json', '{"bytes":1}\n')
    commit('rules and a declaration')
    git('branch', '-q', '-f', 'main')
    const tierAt = () => tierOfChange({ root: repo, base: 'main', head: 'HEAD' }).tier
    write('tooling/growth/new.json', '{"bytes":2}\n')
    commit('a new one')
    expect(tierAt()).toBe('light')
    write('tooling/growth/old.json', '{"bytes":3}\n')
    commit('and an edited one')
    expect(tierAt()).toBe('deep')
    git('reset', '-q', '--hard', 'main')
    git('mv', 'tooling/growth/old.json', 'tooling/growth/moved.json')
    commit('renamed')
    expect(tierAt()).toBe('deep')
  })

  it('takes the head\'s rules when the base has none, and answers deep when neither has', () => {
    git('checkout', '-q', '--orphan', 'bare')
    git('rm', '-rq', '--cached', '.')
    rmSync(join(repo, '.centralu'), { recursive: true, force: true })
    write('x.txt', 'x\n')
    commit('no rules')
    expect(tierOfChange({ root: repo, base: 'bare', head: 'bare' })).toMatchObject({ tier: 'deep', line: 'Tier: deep (no .centralu/tiers.json at bare or bare).' })
    expect(tierOfChange({ root: repo, base: 'top', head: 'main', rulesRef: 'bare' }).rulesFrom).toBe('main')
  })

  it('answers deep, and exits 2, when the change cannot be judged', () => {
    let out = ''
    let status = 0
    try {
      execFileSync(process.execPath, [join(ROOT, 'scripts/tier.mjs'), '--json', '--base', 'nowhere'], { cwd: repo, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? '')
      status = (e as { status?: number }).status ?? 0
    }
    expect(status).toBe(2)
    expect(JSON.parse(out)).toMatchObject({ tier: 'deep', line: 'Tier: deep (the change could not be judged: nowhere is not a commit here.).' })
  })

  it('reads its arguments, and refuses one it does not know', () => {
    expect(parseArgs([])).toEqual({ base: 'origin/main', head: 'HEAD', json: false, paths: null })
    expect(parseArgs(['--base', 'main', '--json', '--', 'a.ts', '--b'])).toEqual({ base: 'main', head: 'HEAD', json: true, paths: ['a.ts', '--b'] })
    expect(() => parseArgs(['--bass', 'x'])).toThrow('Unknown argument --bass')
    expect(() => parseArgs(['--base', '--json'])).toThrow('--base needs a ref.')
  })

  it('refuses a rules ref that is not there, rather than judging the change by its own rules', () => {
    write('src/a.ts', 'b\n')
    commit('change')
    expect(() => tierOfChange({ root: repo, base: 'main', head: 'top', rulesRef: 'origin/main' })).toThrow('origin/main is not a commit here.')
  })
})

describe('pnpm tier reads a file\'s mode, not only its name (#1259 review)', () => {
  const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', LC_ALL: 'C' }
  let repo = ''
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8', env: GIT_ENV }).trim()
  const gitIn = (input: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: GIT_ENV, input }).trim()
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  /** Puts `path` in the index with `mode` and a blob of `text` (a link's target), as git stores a link on any system */
  const stage = (path: string, mode: string, text: string) => {
    const sha = mode === '160000' ? 'c0ffee0000000000000000000000000000000000' : gitIn(text, 'hash-object', '-w', '--stdin')
    git('update-index', '--add', '--cacheinfo', `${mode},${sha},${path}`)
  }
  const judge = () => tierOfChange({ root: repo, base: 'main', head: 'top' })

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'cc-tier-modes-'))
    git('init', '-q', '-b', 'main')
    write(RULES_FILE, JSON.stringify({ tiers: ['auto', 'light', 'deep', 'person'], fallback: 'light', rules: [{ id: 'docs', tier: 'auto', paths: ['docs/**'], why: 'documents' }] }))
    write('docs/a.md', 'a\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'main')
    git('checkout', '-q', '-b', 'top')
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('takes a plain document as auto, and the same name as a symbolic link as deep', () => {
    write('docs/b.md', 'b\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'a document')
    expect(judge().tier).toBe('auto')
    stage('docs/icon.svg', '120000', '../../../outside/secret.svg')
    git('commit', '-q', '-m', 'a link')
    const r = judge()
    expect(r.tier).toBe('deep')
    expect(r.because).toEqual([{ path: 'docs/icon.svg', tier: 'deep', rules: [], mode: 'a symbolic link' }])
    expect(r.line).toBe('Tier: deep, from `docs/icon.svg` (a symbolic link); the other files: 1 auto.')
    expect(r.text).toContain('a symbolic link, so deep whatever its name says')
  })

  it('takes a submodule as deep, also where git is told to ignore submodules', () => {
    git('config', 'diff.ignoreSubmodules', 'all')
    stage('docs/vendor', '160000', '')
    git('commit', '-q', '-m', 'a submodule')
    expect(judge().because).toEqual([{ path: 'docs/vendor', tier: 'deep', rules: [], mode: 'a submodule' }])
  })

  it('takes a file made executable, a new executable file, or one edited while executable, as at least light; the bit taken away is nothing', () => {
    git('update-index', '--chmod=+x', 'docs/a.md')
    stage('docs/run.txt', '100755', 'echo hi\n')
    git('commit', '-q', '-m', 'executables')
    const r = judge()
    expect(r.tier).toBe('light')
    expect(r.because.map((f: { path: string; mode?: string }) => [f.path, f.mode])).toEqual([
      ['docs/a.md', 'an executable file'],
      ['docs/run.txt', 'an executable file'],
    ])
    // Already executable on the base, and only its content edited: still something that runs. Staged through the index
    // with its mode, not `git add`: where core.fileMode is true (Linux, macOS) `git add` takes the mode of the file on
    // disk, 644 here, and would commit the bit taken away instead (which is rightly auto, below)
    stage('docs/a.md', '100755', 'edited\n')
    git('commit', '-q', '-m', 'edit an executable')
    const edited = tierOfChange({ root: repo, base: 'top~1', head: 'top' })
    expect(git('diff', '--raw', 'top~1', 'top')).toMatch(/^:100755 100755 [0-9a-f]+ [0-9a-f]+ M\tdocs\/a\.md$/)
    expect(edited.because).toEqual([{ path: 'docs/a.md', tier: 'light', rules: [], mode: 'an executable file' }])
    git('update-index', '--chmod=-x', 'docs/a.md')
    git('rm', '-q', '--cached', 'docs/run.txt')
    git('commit', '-q', '-m', 'not executable again')
    expect(tierOfChange({ root: repo, base: 'top~1', head: 'top' }).tier).toBe('auto')
  })

  it('takes deleting a link as deep too, and judges a bare list of paths by name alone', () => {
    git('checkout', '-q', 'main')
    stage('docs/old-link', '120000', 'a.md')
    git('commit', '-q', '-m', 'a link on main')
    git('checkout', '-q', '-B', 'top', 'main')
    git('rm', '-q', '--cached', 'docs/old-link')
    git('commit', '-q', '-m', 'drop the link')
    expect(judge().because[0]).toMatchObject({ path: 'docs/old-link', mode: 'a symbolic link' })
    expect(classify(['docs/icon.svg'], parseRules(readFileSync(join(repo, RULES_FILE), 'utf8'))).tier).toBe('auto')
  })
})
