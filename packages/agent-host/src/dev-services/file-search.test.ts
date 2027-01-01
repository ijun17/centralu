import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { boundGit } from './git-exec.js'
import { filesEndingWith, heldFileIndexes, invalidateFileIndex, score, searchFiles } from './file-search.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'

describe('file fuzzy score', () => {
  const rank = (paths: string[], q: string) =>
    paths
      .map((p) => ({ p, s: score(p, q) }))
      .filter((x): x is { p: string; s: number } => x.s !== null)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.p)

  it('a file-name match ranks above a path match', () => {
    const out = rank(
      ['packages/session/core/util.ts', 'packages/ui/src/features/session/SessionView.tsx'],
      'session',
    )
    expect(out[0]).toBe('packages/ui/src/features/session/SessionView.tsx')
  })

  it('a match starting earlier in the name ranks higher', () => {
    const out = rank(['src/UserSession.ts', 'src/SessionView.tsx'], 'session')
    expect(out[0]).toBe('src/SessionView.tsx')
  })

  it('a shallower path ranks slightly higher (all else equal)', () => {
    const out = rank(['a/b/c/d/e/App.tsx', 'src/App.tsx'], 'app.tsx')
    expect(out[0]).toBe('src/App.tsx')
  })

  it('accepts scattered letters too (a subsequence)', () => {
    expect(score('src/SessionView.tsx', 'ssnvw')).not.toBeNull()
    expect(score('src/SessionView.tsx', 'zzz')).toBeNull()
  })

  it('an empty query lets everything through', () => {
    expect(score('anything.ts', '')).toBe(0)
  })
})

describe('searchFiles — Korean file names', () => {
  const dirs: string[] = []
  const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), 'cc-search-'))
    dirs.push(d)
    return d
  }
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('finds a Korean file in the repository under its exact name', async () => {
    const d = tmp()
    execFileSync('git', ['init', '-q'], { cwd: d })
    writeFileSync(join(d, '한글파일.md'), '')
    writeFileSync(join(d, 'plain.md'), '')

    expect((await searchFiles(d, boundGit(d), '한글')).map((h) => h.path)).toEqual(['한글파일.md'])
    expect((await searchFiles(d, boundGit(d), '')).map((h) => h.path).sort()).toEqual(['plain.md', '한글파일.md'])
  })

  it('finds a name whichever way its letters are stored and typed, and names the file as the disk does (#3467)', async () => {
    for (const stored of ['NFC', 'NFD']) {
      const d = tmp()
      const path = `notes/${'회의록.md'.normalize(stored)}`
      mkdirSync(join(d, 'notes'))
      writeFileSync(join(d, path), stored)
      for (const typed of ['NFC', 'NFD']) {
        expect(await searchFiles(d, boundGit(d), '회의록'.normalize(typed)), `${stored}, typed ${typed}`).toEqual([{ path, name: path.slice('notes/'.length) }])
        expect(await filesEndingWith(d, boundGit(d), ['회의록.md'.normalize(typed)]), `${stored}, asked ${typed}`).toEqual([[path]])
      }
    }
  })

  it('finds a cited file that lies directly in the folder, and no file whose name only ends like it', async () => {
    const d = tmp()
    const path = '회의록.md'.normalize('NFD')
    writeFileSync(join(d, path), '')
    writeFileSync(join(d, `my-${path}`), '')

    expect(await filesEndingWith(d, boundGit(d), ['회의록.md'.normalize('NFC')])).toEqual([[path]])
  })

  it('finds a name stored as single letters in a repository too, and what it returns opens', async () => {
    const d = tmp()
    execFileSync('git', ['init', '-q'], { cwd: d })
    writeFileSync(join(d, '회의록.md'.normalize('NFD')), 'the minutes')

    const hits = await searchFiles(d, boundGit(d), '회의록'.normalize('NFC'))
    expect(hits.map((h) => readFileSync(join(d, h.path), 'utf8'))).toEqual(['the minutes'])
  })

  it('answers from git as soon as it may ask git, and from the folder again when it may not', async () => {
    const d = tmp()
    execFileSync('git', ['init', '-q'], { cwd: d })
    writeFileSync(join(d, '.gitignore'), 'made.log\n')
    writeFileSync(join(d, 'made.log'), '')

    for (const [git, hits] of [[null, 1], [boundGit(d), 0], [null, 1]] as const) expect(await searchFiles(d, git, 'made')).toHaveLength(hits)
  })

  it('a nested file in a folder that is not a repository comes back with / and its own name', async () => {
    const d = tmp()
    mkdirSync(join(d, 'src', 'deep'), { recursive: true })
    writeFileSync(join(d, 'src', 'deep', 'Widget.tsx'), '')

    expect(await searchFiles(d, boundGit(d), 'Widget')).toEqual([{ path: 'src/deep/Widget.tsx', name: 'Widget.tsx' }])
  })
})

describe('the file index cache lets go of roots nobody searches any more (#392)', () => {
  const dirs: string[] = []
  afterEach(async () => {
    for (const d of dirs.splice(0)) await removeTree(d)
  })

  it('a stale index is swept when another root is searched', async () => {
    invalidateFileIndex()
    const a = tempRoot('cc-fs-a-')
    const b = tempRoot('cc-fs-b-')
    dirs.push(a, b)
    writeFileSync(join(a, 'one.ts'), '')
    writeFileSync(join(b, 'two.ts'), '')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    await searchFiles(a, boundGit(a), 'one', 5)
    clock.mockReturnValue(now + 60_000)
    await searchFiles(b, boundGit(b), 'two', 5)
    clock.mockRestore()
    expect(heldFileIndexes()).toBe(1)
  })
})
