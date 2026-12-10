import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearedOf, COMMENTS_HELD, formatHeld, heldNow, tighten, tightenFile, type Held } from './comments-tighten.js'
import { gitAsT } from './git-fixture.test-helpers.js'
import { tempDir } from './pre-pr.test-helpers.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** A source text whose share of comment lines is `comments` in `comments + code` */
const withShare = (comments: number, code: number) =>
  [...Array.from({ length: code }, (_, i) => `export const a${i} = ${i}`), ...Array.from({ length: comments }, (_, i) => `// note ${i}`)].join('\n') + '\n'

describe('tooling/comments-held.js (#2744)', () => {
  it('is in the form `pnpm comments:tighten` writes, so the queue rewriting it reorders nothing', () => {
    expect(readFileSync(join(ROOT, COMMENTS_HELD), 'utf8').replace(/\r\n/g, '\n')).toBe(formatHeld(heldNow()))
  })

  it('only lowers and takes out lines; a share above its line is kept and named', () => {
    const held: Held = { left: ['p/gone.ts', 'p/cleared.ts', 'p/kept.ts'], share: { 'p/low.ts': 45, 'p/same.ts': 40, 'p/under.ts': 45, 'p/up.ts': 40, 'p/gone.ts': 50 } }
    const now: Record<string, number | null> = { 'p/low.ts': 41, 'p/same.ts': 40, 'p/under.ts': 35, 'p/up.ts': 44, 'p/gone.ts': null }
    const { next, raised } = tighten(held, (f) => now[f] ?? null, new Set(['p/cleared.ts']), (f) => f === 'p/gone.ts')
    expect(next).toEqual({ left: ['p/kept.ts'], share: { 'p/low.ts': 41, 'p/same.ts': 40, 'p/up.ts': 40 } })
    expect(raised).toEqual(['p/up.ts: 44% of comment lines, over its line of 40'])
    // A text that does not parse keeps its line: the guard cannot have read it
    expect(tighten({ left: [], share: { 'p/broken.ts': 50 } }, () => undefined, new Set(), () => false).next.share).toEqual({ 'p/broken.ts': 50 })
    // Nothing to lower: the same lines, nothing raised
    expect(tighten(next, (f) => next.share[f] ?? null, new Set(), () => false)).toEqual({ next, raised: [] })
  })

  describe('on a checkout', () => {
    const SRC = 'packages/agent-host/src/mail'
    let repo = ''
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    beforeEach(() => {
      repo = tempDir('cc-comments-tighten-')
      gitAsT(repo, 'init', '-q', '-b', 'main')
      mkdirSync(join(repo, 'tooling'))
      write(`${SRC}/finding.ts`, 'f()\n// It used to wait.\n')
      write(`${SRC}/clean.ts`, 'export const b = 1\n')
      write(`${SRC}/forty.ts`, withShare(40, 60))
      write(`${SRC}/fifty.ts`, withShare(50, 50))
      write(`${SRC}/broken.ts`, 'export const = (\n// It used to wait.\n')
      gitAsT(repo, 'add', '-A')
      write(`${SRC}/untracked.ts`, 'f()\n// It used to wait.\n')
      write(`${SRC}/loose.ts`, withShare(50, 50))
    })
    afterEach(() => rmSync(repo, { recursive: true, force: true }))

    it('writes the lowered lines and takes out a left file that is cleared or untracked', async () => {
      const held: Held = { left: [`${SRC}/finding.ts`, `${SRC}/clean.ts`, `${SRC}/untracked.ts`], share: { [`${SRC}/forty.ts`]: 45, [`${SRC}/fifty.ts`]: 50 } }
      expect(await tightenFile(repo, held)).toEqual([])
      expect(readFileSync(join(repo, COMMENTS_HELD), 'utf8')).toBe(formatHeld({ left: [`${SRC}/finding.ts`], share: { [`${SRC}/fifty.ts`]: 50, [`${SRC}/forty.ts`]: 40 } }))
    })

    it('keeps a file that does not parse, left or held, and takes out a held file git does not track', async () => {
      const held: Held = { left: [`${SRC}/broken.ts`], share: { [`${SRC}/broken.ts`]: 50, [`${SRC}/loose.ts`]: 50 } }
      expect(await tightenFile(repo, held)).toEqual([])
      expect(readFileSync(join(repo, COMMENTS_HELD), 'utf8')).toBe(formatHeld({ left: [`${SRC}/broken.ts`], share: { [`${SRC}/broken.ts`]: 50 } }))
    })

    it('reads no file for an empty list (ESLint would read the whole folder)', async () => {
      expect(await clearedOf(repo, [])).toEqual([])
    })

    it('writes nothing and answers the raise when a file is above its line', async () => {
      const held: Held = { left: [], share: { [`${SRC}/forty.ts`]: 45, [`${SRC}/fifty.ts`]: 48 } }
      expect(await tightenFile(repo, held)).toEqual([`${SRC}/fifty.ts: 50% of comment lines, over its line of 48`])
      expect(() => readFileSync(join(repo, COMMENTS_HELD), 'utf8')).toThrow()
    })
  })
})
