import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  ALLOWLIST_DIR,
  ASSERTIONS,
  lintHeapMb,
  ONE_THREAD_HEAP_MB,
  addedSince,
  compareWithBase,
  eslintOptions,
  formatList,
  mainAssertions,
  mainLists,
  parseList,
  readAllowlist,
  renamesSince,
} from './lint-allowlist.js'
import { SLOW } from './test-timing.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const TURNED_ON: Record<string, string> = {}

function verifyJob(): string {
  const workflow = readFileSync(join(ROOT, '.github/workflows/build.yml'), 'utf8')
  const start = workflow.indexOf('\n  verify:\n')
  const end = workflow.indexOf('\n  fail-fast:\n')
  return workflow.slice(start, end)
}

describe('type-aware lint (#1339)', () => {
  it('keeps every list sorted, one line per file and rule, in its own package', () => {
    const dir = join(ROOT, ALLOWLIST_DIR)
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.txt'))) {
      const text = readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n')
      expect(formatList(parseList(text, name)), `${ALLOWLIST_DIR}/${name} as \`pnpm lint:tighten\` writes it`).toBe(text)
    }
    expect(() => readAllowlist(ROOT)).not.toThrow()
  })

  it(
    "lists nothing main's lists do not: no new or higher line but a renamed file's own",
    () => {
      const main = mainLists(ROOT, process.env.CC_LINT_BASE ?? 'origin/main')
      if (main.kind === 'before-lists') {
        console.warn(`type-aware-lint.test.ts: main has no lists yet at ${main.base}; this change brings them`)
        return
      }
      if (main.kind !== 'lists') {
        expect(process.env.CC_LINT_BASE, `main's lists: ${main.why}`).toBeUndefined()
        console.warn(`type-aware-lint.test.ts: not compared with main's lists (${main.why})`)
        return
      }
      const renames = renamesSince(ROOT, main.base)
      const added = addedSince(ROOT, main.base)
      expect(renames, `the renames since ${main.base}`).not.toBeNull()
      expect(added, `the files added since ${main.base}`).not.toBeNull()
      const raised = compareWithBase(main.lists, readAllowlist(ROOT), renames ?? [], added ?? []).filter((line) => !Object.keys(TURNED_ON).some((rule) => line.includes(` ${rule} `)))
      expect(
        raised,
        `${ALLOWLIST_DIR}/ lists more than main's lists: fix the new findings instead. Only a file git sees renamed takes ` +
          'its lines along (`pnpm lint:tighten`); code moved into another file is a new finding there.',
      ).toEqual([])
    },
    60_000 * SLOW,
  )

  it("holds no type-assertion ceiling above main's: they only come down", () => {
    const main = mainAssertions(ROOT, process.env.CC_LINT_BASE ?? 'origin/main')
    if (main.kind !== 'ceilings') {
      if (main.kind === 'unreadable') expect(process.env.CC_LINT_BASE, `main's ceilings: ${main.why}`).toBeUndefined()
      console.warn(`type-aware-lint.test.ts: ceilings not compared with main's (${main.why})`)
      return
    }
    for (const [pkg, n] of Object.entries(ASSERTIONS)) expect(n, `${pkg}: ASSERTIONS in tooling/lint-allowlist.ts is above main's ${main.ceilings[pkg] ?? 0}; fix the assertions instead`).toBeLessThanOrEqual(main.ceilings[pkg] ?? 0)
  })

  it('has a weekly job lower stale lines in one pull request, with no dependency code where the write token is', () => {
    const workflow = readFileSync(join(ROOT, '.github/workflows/lint-tighten.yml'), 'utf8')
    expect(workflow).toMatch(/schedule:\s*\n(\s*#.*\n)*\s*- cron:/)
    expect(workflow).toMatch(/^permissions: \{\}$/m)
    const tighten = workflow.slice(workflow.indexOf('\n  tighten:\n'), workflow.indexOf('\n  open:\n'))
    const open = workflow.slice(workflow.indexOf('\n  open:\n'))
    expect(tighten).toMatch(/pnpm install/)
    expect(tighten).toMatch(/contents: read/)
    expect(tighten).not.toMatch(/: write/)
    expect(tighten).toMatch(/persist-credentials: false/)
    expect(tighten).toMatch(/pnpm lint:tighten \|\| rc=\$\?/)
    expect(tighten).toMatch(/if \[ "\$rc" -gt 1 \]; then/)
    expect(open).toMatch(/contents: write/)
    expect(open).not.toMatch(/\bpnpm\b|\bnpm\b|\bnode\b|\btsx\b/)
    expect(open).toMatch(/branch='lint-tighten\/weekly'/)
    expect(open).not.toMatch(/pull-requests:/)
    expect(open.split('\n').filter((l) => /\bgh pr create\b/.test(l) && !/^\s*echo /.test(l))).toEqual([])
    expect(open).toMatch(/echo "gh pr create --base main --head \$branch /)
    expect(open).toMatch(/GITHUB_STEP_SUMMARY/)
  })

  it("is given main's history and made to compare in CI's verify job", () => {
    const job = verifyJob()
    expect(job).toMatch(/fetch-depth: 0/)
    expect(job).toMatch(/filter: blob:none/)
    expect(job).toMatch(/CC_LINT_BASE: origin\/main/)
    expect(readFileSync(join(ROOT, '.github/scripts/bundle-base.mjs'), 'utf8')).toMatch(/--is-shallow-repository/)
  })

  it('runs ESLint on two threads, and on one where two programs crowd the memory and the heap was raised at the start', () => {
    const GB = 1024 ** 3
    expect(eslintOptions(ROOT, 16 * GB, ONE_THREAD_HEAP_MB).concurrency).toBe(2)
    expect(eslintOptions(ROOT, 7 * GB, ONE_THREAD_HEAP_MB).concurrency).toBe('off')
    expect(eslintOptions(ROOT, 7 * GB, ONE_THREAD_HEAP_MB - 1).concurrency).toBe(2)
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    for (const name of ['lint', 'lint:tighten']) expect(scripts[name], name).toContain(`tsx --max-old-space-size=${ONE_THREAD_HEAP_MB} tooling/lint.ts`)
    expect(readFileSync(join(ROOT, 'tooling/lint.ts'), 'utf8')).toMatch(/new ESLint\(eslintOptions\(ROOT\)\)/)
  })

  it('sizes the heap of each ESLint thread for the runner and raises it before the threads start', () => {
    const GB = 1024 ** 3
    expect(lintHeapMb(7 * GB)).toBe(3584)
    expect(lintHeapMb(2 * GB)).toBe(2048)
    expect(lintHeapMb(64 * GB)).toBe(4096)
    const lint = readFileSync(join(ROOT, 'tooling/lint.ts'), 'utf8')
    const flag = lint.indexOf('setFlagsFromString(`--max-old-space-size=${Math.max(lintHeapMb(totalmem())')
    expect(flag).toBeGreaterThan(-1)
    expect(flag).toBeLessThan(lint.indexOf('new ESLint('))
  })
})
