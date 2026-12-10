import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error — plain .mjs script, no types
import { onlyTightens, RULES_FILE, tierOfChange, TIGHTENED_TIER } from '../scripts/tier.mjs'

/*
 * A change that only tightens tooling/guard-exceptions.js (#2618): lowering a held number comes with a light change that
 * removes a site, and must not make it deep. Anything that could let more through stays deep.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const LIST = 'tooling/guard-exceptions.js'
const HELD = 'tooling/comments-held.js'
const BEFORE = [
  'export const EXCEPTIONS = {',
  "  'no-hand-split': {",
  "    'packages/protocol/src/paths.ts': {",
  "      reason: 'the one file',",
  '      count: 2,',
  '    },',
  '  },',
  '}',
  'export const COMMENT_SHARE_HELD = {',
  '  files: {',
  "    'packages/a.ts': 38,",
  "    'packages/b.ts': 40,",
  '  },',
  '}',
  '',
].join('\n')

describe('a list of exceptions only tightened', () => {
  it('is a lowered number or a whole entry taken out, and nothing else', () => {
    expect(onlyTightens(BEFORE, BEFORE.replace("'packages/a.ts': 38", "'packages/a.ts': 37"))).toBe(true)
    expect(onlyTightens(BEFORE, BEFORE.replace("    'packages/b.ts': 40,\n", ''))).toBe(true)
    expect(onlyTightens(BEFORE, BEFORE.replace('      count: 2,', '      count: 1,'))).toBe(true)
    expect(onlyTightens(BEFORE, BEFORE.replace("    'packages/protocol/src/paths.ts': {\n      reason: 'the one file',\n      count: 2,\n    },\n", ''))).toBe(true)
    // More let through, or something else said
    expect(onlyTightens(BEFORE, BEFORE.replace("'packages/a.ts': 38", "'packages/a.ts': 39"))).toBe(false)
    expect(onlyTightens(BEFORE, BEFORE.replace("    'packages/b.ts': 40,\n", "    'packages/b.ts': 40,\n    'packages/c.ts': 1,\n"))).toBe(false)
    expect(onlyTightens(BEFORE, BEFORE.replace("'packages/a.ts': 38", "'packages/z.ts': 37"))).toBe(false)
    expect(onlyTightens(BEFORE, BEFORE.replace("reason: 'the one file'", "reason: 'any file'"))).toBe(false)
    // A digit that is not an entry's number is a rewording: a reason's date, an issue cited, a path, a comment
    const cited = BEFORE.replace("reason: 'the one file',", "reason: 'the one file (#1160, 2026-10-18)',")
    expect(onlyTightens(cited, cited.replace('#1160', '#1159'))).toBe(false)
    expect(onlyTightens(cited, cited.replace('2026-10-18', '2026-10-17'))).toBe(false)
    expect(onlyTightens(BEFORE, BEFORE.replace("'packages/b.ts': 40", "'packages/b1.ts': 40").replace("'packages/b1.ts'", "'packages/b.ts'"))).toBe(false)
    const numbered = BEFORE.replace("    'packages/b.ts': 40,", "    'packages/v48-v54.ts': 40,")
    expect(onlyTightens(numbered, numbered.replace('v48-v54', 'v48-v5'))).toBe(false)
    const commented = BEFORE.replace('  files: {', '  // at most a 35% share\n  files: {')
    expect(onlyTightens(commented, commented.replace('35%', '3%'))).toBe(false)
    // Only within the ceilings: a list of lines, or a later export holding a floor, is not judged
    const others = `${BEFORE}export const COMMENTS_LEFT = [\n  'packages/x.ts',\n  'packages/y.ts',\n]\nexport const LEAST_SHARE = {\n  files: {\n    'packages/z.ts': 20,\n  },\n}\n`
    expect(onlyTightens(others, others.replace("  'packages/x.ts',\n", ''))).toBe(false)
    expect(onlyTightens(others, others.replace("'packages/z.ts': 20", "'packages/z.ts': 10"))).toBe(false)
    expect(onlyTightens(others, others.replace("    'packages/z.ts': 20,\n", ''))).toBe(false)
    expect(onlyTightens(others, others.replace("'packages/a.ts': 38", "'packages/a.ts': 37"))).toBe(true)
    // A count taken out of its entry lets every finding of that file through
    expect(onlyTightens(BEFORE, BEFORE.replace('      count: 2,\n', ''))).toBe(false)
    expect(onlyTightens(BEFORE, BEFORE)).toBe(false)
  })
})

describe('pnpm tier on a change to the list', () => {
  const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', LC_ALL: 'C' }
  let repo = ''
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8', env: GIT_ENV }).trim()
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  const change = (text: string, list = LIST) => {
    write(list, text)
    write('packages/agent-host/src/x.ts', 'export const x = 2\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'change')
    return tierOfChange({ root: repo, base: 'main', head: 'top' })
  }

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'cc-tier-tightened-'))
    git('init', '-q', '-b', 'main')
    write(RULES_FILE, readFileSync(join(ROOT, RULES_FILE), 'utf8'))
    write(LIST, BEFORE)
    write(HELD, BEFORE)
    write('packages/agent-host/src/x.ts', 'export const x = 1\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'main')
    git('checkout', '-q', '-b', 'top')
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('keeps the tier of the rest of the change when the list only goes down, and is deep when it lets more through', () => {
    const r = change(BEFORE.replace("'packages/a.ts': 38", "'packages/a.ts': 37"))
    expect(r.tier).toBe('light')
    expect(r.files.find((f: { path: string }) => f.path === LIST)).toMatchObject({ tier: TIGHTENED_TIER, tightens: 'deep' })
    const raised = change(BEFORE.replace("'packages/a.ts': 38", "'packages/a.ts': 39"))
    expect(raised.tier).toBe('deep')
    expect(raised.because.map((f: { path: string }) => f.path)).toEqual([LIST])
  })

  it('judges tooling/comments-held.js, which comments:tighten writes, the same way (#2744)', () => {
    expect(change(BEFORE.replace("'packages/a.ts': 38", "'packages/a.ts': 37"), HELD).tier).toBe('light')
    expect(change(BEFORE.replace("'packages/a.ts': 38", "'packages/a.ts': 39"), HELD).tier).toBe('deep')
  })
})
