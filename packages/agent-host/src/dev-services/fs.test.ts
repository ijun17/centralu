import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  baseName,
  copyTree,
  dropEscapingLinks,
  importFile,
  listDir,
  moveEntry,
  moveTarget,
  prepareCopyTarget,
  readTextFile,
  resolveEntry,
  resolveExisting,
  resolveTarget,
  safeJoin,
} from './fs.js'
import { boundGit } from './git-exec.js'
import { assertCreatePath, assertExistingPathSync } from './path-guard.js'
import { itSymlink, linkDir } from '../link.test-helpers.js'
import { traitsFor } from '../os.js'
import { realOs } from '../os/real.js'

let root = ''
const extraDirs: string[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cc-fs-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  for (const d of extraDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function outsideDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'cc-fs-outside-'))
  extraDirs.push(d)
  return d
}

describe('safeJoin — never leaves the project', () => {
  it('a path inside is joined as-is', () => {
    expect(safeJoin(root, 'src/a.ts')).toBe(join(root, 'src/a.ts'))
  })

  it('an empty path is the root itself (this is what the tree\'s first listing arrives as)', () => {
    expect(safeJoin(root, '')).toBe(root)
  })

  it.each([
    ['../etc/passwd', 'one level up'],
    ['../../etc/passwd', 'two levels up'],
    ['src/../../outside.txt', 'going in and back out'],
    ['/etc/passwd', 'an absolute path'],
  ])('%s is rejected (%s)', (rel) => {
    expect(() => safeJoin(root, rel)).toThrow(/outside the project/)
  })

  it('a sibling directory whose name overlaps the root\'s is not inside it', () => {
    const sibling = `${root}-sibling`
    mkdirSync(sibling)
    try {
      expect(() => safeJoin(root, `../${sibling.split('/').pop()}/x.txt`)).toThrow(/outside the project/)
    } finally {
      rmSync(sibling, { recursive: true, force: true })
    }
  })
})

describe('baseName — a path cannot pass itself off as a name', () => {
  it('only the last segment survives', () => {
    expect(baseName('src/app/a.ts')).toBe('a.ts')
    expect(baseName('a.ts')).toBe('a.ts')
  })

  it('a name that climbs is not a name', () => {
    expect(() => baseName('..')).toThrow(/Not a file name/)
    expect(() => baseName('')).toThrow(/Not a file name/)
    expect(baseName('../../x')).toBe('x')
  })

  it.runIf(process.platform === 'win32')('the separator decision is left to the platform — on Windows `\\` separates, and such a name is refused', () => {
    expect(() => baseName('src/a\\b.txt')).toThrow(/Not a file name/)
    expect(() => moveTarget('src/..\\..\\x.md', 'dst')).toThrow(/Not a file name/)
    expect(() => baseName('src/C:x.md')).toThrow(/Not a file name/)
    for (const input of ['src/app/a.ts', 'a\\b.txt', '../../.ssh/authorized_keys', 'x.md']) {
      let name: string
      try {
        name = baseName(input)
      } catch {
        continue
      }
      expect(name).not.toContain(sep)
      expect(name).not.toContain('/')
    }
  })

  it.skipIf(process.platform === 'win32')('the separator decision is left to the platform — here `\\` is part of the name', () => {
    expect(baseName('src/a\\b.txt')).toBe('a\\b.txt')
    for (const input of ['src/app/a.ts', 'a\\b.txt', '../../.ssh/authorized_keys', 'x.md']) {
      let name: string
      try {
        name = baseName(input)
      } catch {
        continue
      }
      expect(name).not.toContain(sep)
    }
  })
})

describe('listDir — a project that is not a repository', () => {
  it('the host survives even if git dies before reading a list longer than the pipe holds', async () => {
    const input = Array.from({ length: 5_000 }, (_, i) => `${String(i).padStart(4, '0')}-${'n'.repeat(200)}.txt`).join('\0')
    expect(input.length).toBeGreaterThan(16 * 65_536)
    const failed = await boundGit(root).run(['check-ignore', '--stdin', '-z'], { input }).then(
      () => null,
      (e: { code?: unknown }) => e,
    )
    expect(failed?.code).toBe(128)
  })

  it('nothing is ignored, so every entry is listed as not ignored', async () => {
    const names = ['a.txt', 'b.log', 'c.md']
    for (const n of names) writeFileSync(join(root, n), '')
    const entries = await listDir(root, boundGit(root), '')
    expect(entries.map((e) => e.name)).toEqual(names)
    expect(entries.every((e) => !e.ignored)).toBe(true)
  })
})

describe('listDir — the ignore decision for a Korean name (#176)', () => {
  it('an ignored Korean file is shown as ignored too', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root })
    writeFileSync(join(root, '.gitignore'), '무시됨.log\nascii.log\n')
    for (const n of ['무시됨.log', 'ascii.log', '한글파일.md']) writeFileSync(join(root, n), '')

    const ignored = Object.fromEntries((await listDir(root, boundGit(root), '')).map((e) => [e.name.normalize('NFC'), e.ignored]))
    expect(ignored).toMatchObject({ '무시됨.log': true, 'ascii.log': true, '한글파일.md': false })
  })
})

describe('copyTree — the ordinary copy after a clone stops partway (#167)', () => {
  itSymlink('deletes the half-finished result and copies again from scratch', async () => {
    const src = join(root, 'src')
    mkdirSync(join(src, 'pkg'), { recursive: true })
    writeFileSync(join(src, 'pkg', 'index.js'), 'module.exports = 1\n')
    symlinkSync('pkg', join(src, 'alias'))
    const dst = join(root, 'dst')
    const halfClone = async () => {
      mkdirSync(join(dst, 'pkg'), { recursive: true })
      symlinkSync('pkg', join(dst, 'alias'))
      return false
    }

    await copyTree(src, dst, { clone: halfClone })
    expect(readFileSync(join(dst, 'alias', 'index.js'), 'utf8')).toBe('module.exports = 1\n')
    expect(lstatSync(join(dst, 'alias')).isSymbolicLink()).toBe(true)
  })

  it('a junction or whole link into the project leads into the copy', async () => {
    const project = join(root, 'project')
    mkdirSync(join(project, 'packages', 'a'), { recursive: true })
    linkDir(join(project, 'packages', 'a'), join(project, 'linked'))
    const worktree = join(root, 'worktree')
    await copyTree(project, worktree, { clone: async () => false })
    expect(realpathSync.native(join(worktree, 'linked'))).toBe(realpathSync.native(join(worktree, 'packages', 'a')))
  })

  it('never writes a folder through a link that is already in the copy', async () => {
    const outside = outsideDir()
    writeFileSync(join(outside, 'app.conf'), 'theirs')
    mkdirSync(join(root, 'src', 'local'), { recursive: true })
    writeFileSync(join(root, 'src', 'local', 'app.conf'), 'mine')
    mkdirSync(join(root, 'dst'))
    linkDir(outside, join(root, 'dst', 'local'))

    await expect(copyTree(join(root, 'src'), join(root, 'dst'), { clone: async () => false })).rejects.toThrow(/Cannot overwrite non-directory/)
    expect(readFileSync(join(outside, 'app.conf'), 'utf8')).toBe('theirs')
  })

  itSymlink('replaces a link that is already in the copy', async () => {
    const outside = outsideDir()
    writeFileSync(join(outside, 'app.conf'), 'theirs')
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src', 'app.conf'), 'mine')
    symlinkSync('app.conf', join(root, 'src', 'alias.conf'))
    mkdirSync(join(root, 'dst'))
    for (const name of ['app.conf', 'alias.conf']) symlinkSync(join(outside, 'app.conf'), join(root, 'dst', name))

    await copyTree(join(root, 'src'), join(root, 'dst'), { clone: async () => false })
    expect(readFileSync(join(outside, 'app.conf'), 'utf8')).toBe('theirs')
    expect(lstatSync(join(root, 'dst', 'app.conf')).isFile()).toBe(true)
    expect(readFileSync(join(root, 'dst', 'alias.conf'), 'utf8')).toBe('mine')
  })
})

describe.runIf(traitsFor().cpKeepsLinks)('copyTree where links are kept and no clone could be made', () => {
  it('leaves the host free while a file is being copied, and the whole tree is there once it says so (#3164)', async () => {
    const src = join(root, 'src')
    for (const name of ['a', 'b']) {
      mkdirSync(join(src, name), { recursive: true })
      writeFileSync(join(src, name, 'in'), name)
    }
    let release = () => {}
    const released = new Promise<void>((resolve) => (release = resolve))
    let reach = () => {}
    const reached = new Promise<'held'>((resolve) => (reach = () => resolve('held')))
    const files = realOs().files.promises
    const copyFile = files.copyFile
    const spy = vi.spyOn(files, 'copyFile').mockImplementation(async (from, to, mode) => {
      reach()
      await released
      return copyFile(from, to, mode)
    })
    try {
      const copied = copyTree(src, join(root, 'dst'), { clone: async () => false }).then(() => 'copied' as const)
      expect(await Promise.race([reached, copied])).toBe('held')
      release()
      expect(await copied).toBe('copied')
      expect(['a', 'b'].map((name) => readFileSync(join(root, 'dst', name, 'in'), 'utf8'))).toEqual(['a', 'b'])
    } finally {
      spy.mockRestore()
    }
  })
})

describe('readTextFile — image previews', () => {
  it('a supported raster image is returned as MIME and base64, not text', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    writeFileSync(join(root, 'logo.png'), bytes)

    await expect(readTextFile(root, 'logo.png')).resolves.toEqual({
      text: '',
      truncated: false,
      binary: true,
      bytes: 4,
      image: { mime: 'image/png', data: bytes.toString('base64') },
    })
  })

  it('SVG returns both an image preview and a text read', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
    writeFileSync(join(root, 'logo.svg'), svg)

    await expect(readTextFile(root, 'logo.svg')).resolves.toEqual({
      text: svg,
      truncated: false,
      binary: false,
      bytes: Buffer.byteLength(svg),
      image: { mime: 'image/svg+xml', data: Buffer.from(svg).toString('base64') },
    })
  })

  it('an image over the cap sends no bytes and says why', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(root, 'large.png'), Buffer.alloc(12 * 1024 * 1024))

    await expect(readTextFile(root, 'large.png')).resolves.toMatchObject({
      text: '',
      binary: true,
      bytes: 12 * 1024 * 1024,
      previewError: 'Image is too large to preview (12 MB; limit is 10 MB)',
    })
  })
})

describe('a symlink is only resolved within the project root', () => {
  it('Given a link in the middle of the path points outside When the listing is opened Then it is rejected as outside the project', async () => {
    const outside = outsideDir()
    mkdirSync(join(outside, 'nested'))
    writeFileSync(join(outside, 'nested', 'secret.txt'), 'leak')
    linkDir(outside, join(root, 'linked'))

    await expect(listDir(root, boundGit(root), 'linked/nested')).rejects.toThrow(/outside the project/i)
  })

  itSymlink('Given a link at the end of the path points to a file outside When a shell path is created Then it is rejected as outside the project', async () => {
    const outside = outsideDir()
    writeFileSync(join(outside, 'secret.txt'), 'leak')
    symlinkSync(join(outside, 'secret.txt'), join(root, 'secret.txt'))

    await expect(resolveExisting(root, 'secret.txt')).rejects.toThrow(/outside the project/i)
  })

  itSymlink('Given the item to move is a link pointing outside When it is moved Then the outside file is never moved', async () => {
    const outside = outsideDir()
    writeFileSync(join(outside, 'secret.txt'), 'leak')
    mkdirSync(join(root, 'dst'))
    symlinkSync(join(outside, 'secret.txt'), join(root, 'secret.txt'))

    await expect(moveEntry(root, 'secret.txt', 'dst')).rejects.toThrow(/outside the project/i)
  })

  it('Given the destination folder is a link pointing outside When moving Then nothing is written outside', async () => {
    const outside = outsideDir()
    writeFileSync(join(root, 'a.ts'), 'inside')
    linkDir(outside, join(root, 'drop'))

    await expect(moveEntry(root, 'a.ts', 'drop')).rejects.toThrow(/outside the project/i)
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('inside')
  })

  it('Given the import destination folder is a link When a file is written Then it is not created outside the link', async () => {
    const outside = outsideDir()
    linkDir(outside, join(root, 'drop'))

    await expect(importFile(root, 'drop', 'a.ts', Buffer.from('inside'))).rejects.toThrow(/outside the project/i)
  })

  itSymlink('Given the file to read is a link When text is opened Then the link target is never read', async () => {
    const outside = outsideDir()
    writeFileSync(join(outside, 'secret.txt'), 'leak')
    symlinkSync(join(outside, 'secret.txt'), join(root, 'secret.txt'))

    await expect(readTextFile(root, 'secret.txt')).rejects.toThrow(/outside the project/i)
  })

  itSymlink('Given a broken link When a shell path is created Then it is rejected as a missing file', async () => {
    symlinkSync(join(root, 'missing.txt'), join(root, 'dangling.txt'))

    await expect(resolveExisting(root, 'dangling.txt')).rejects.toThrow(/no longer there/i)
  })

  it('Given the link points inside the project When a file is read Then it is allowed like an ordinary file', async () => {
    mkdirSync(join(root, 'actual'))
    writeFileSync(join(root, 'actual', 'inside.txt'), 'inside')
    linkDir(join(root, 'actual'), join(root, 'linked'))

    await expect(readTextFile(root, 'linked/inside.txt')).resolves.toMatchObject({ text: 'inside', binary: false })
  })

  it('Given the link points inside the project When the listing is opened Then a pnpm-style internal link is followed too', async () => {
    mkdirSync(join(root, 'store/pkg'), { recursive: true })
    writeFileSync(join(root, 'store/pkg', 'index.js'), 'export {}')
    mkdirSync(join(root, 'node_modules'))
    linkDir(join(root, 'store/pkg'), join(root, 'node_modules/pkg'))

    await expect(listDir(root, boundGit(root), 'node_modules/pkg')).resolves.toEqual([
      { name: 'index.js', path: 'node_modules/pkg/index.js', isDir: false, ignored: false },
    ])
  })

})

describe('moveEntry', () => {
  it('moves a file into a folder', async () => {
    writeFileSync(join(root, 'a.ts'), 'hello')
    mkdirSync(join(root, 'src'))
    const res = await moveEntry(root, 'a.ts', 'src')
    expect(res).toEqual({ path: 'src/a.ts', moved: true })
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('hello')
    expect((await listDir(root, boundGit(root), '')).map((e) => e.name)).toEqual(['src'])
  })

  it('a folder moves along with everything inside it', async () => {
    mkdirSync(join(root, 'pkg/sub'), { recursive: true })
    mkdirSync(join(root, 'dest'))
    writeFileSync(join(root, 'pkg/sub/deep.ts'), 'x')
    await moveEntry(root, 'pkg', 'dest')
    expect(readFileSync(join(root, 'dest/pkg/sub/deep.ts'), 'utf8')).toBe('x')
  })

  it('when the spot is taken, nothing moves and it says what it collided with', async () => {
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'a.ts'), 'new')
    writeFileSync(join(root, 'src/a.ts'), 'old')
    await expect(moveEntry(root, 'a.ts', 'src')).rejects.toThrow('src/a.ts already exists')
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('old')
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('new')
  })

  it('putting it where it already is is not a failure, but moved:false', async () => {
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src/a.ts'), 'x')
    expect(await moveEntry(root, 'src/a.ts', 'src')).toEqual({ path: 'src/a.ts', moved: false })
    expect(readFileSync(join(root, 'src/a.ts'), 'utf8')).toBe('x')
  })

  it('a folder cannot be moved into itself', async () => {
    mkdirSync(join(root, 'pkg/sub'), { recursive: true })
    await expect(moveEntry(root, 'pkg', 'pkg/sub')).rejects.toThrow(/into itself/)
  })

  it.runIf(process.platform === 'win32')('a folder spelled in another case is still itself', async () => {
    mkdirSync(join(root, 'pkg/sub'), { recursive: true })
    await expect(moveEntry(root, 'pkg', 'PKG/sub')).rejects.toThrow(/into itself/)
  })

  it('rejects when the source is outside the project', async () => {
    await expect(moveEntry(root, '../outside.txt', '')).rejects.toThrow(/outside the project/)
  })

  it('rejects when the destination is outside the project', async () => {
    writeFileSync(join(root, 'a.ts'), 'x')
    await expect(moveEntry(root, 'a.ts', '../..')).rejects.toThrow(/outside the project/)
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('x')
  })

  it('the project itself cannot be moved', async () => {
    mkdirSync(join(root, 'sub'))
    await expect(moveEntry(root, '', 'sub')).rejects.toThrow(/Cannot move the project itself/)
  })
})

describe('importFile — a file dragged in from outside', () => {
  it('writes into the folder and returns the new path', async () => {
    mkdirSync(join(root, 'assets'))
    const res = await importFile(root, 'assets', 'shot.png', Buffer.from('bytes'))
    expect(res).toEqual({ path: 'assets/shot.png' })
    expect(readFileSync(join(root, 'assets/shot.png'), 'utf8')).toBe('bytes')
  })

  it('cannot leave the destination even when a path is mixed into the name', async () => {
    mkdirSync(join(root, 'assets'))
    const res = await importFile(root, 'assets', '../../evil.txt', Buffer.from('x'))
    expect(res.path).toBe('assets/evil.txt')
  })

  it('does not overwrite when the same name already exists', async () => {
    writeFileSync(join(root, 'shot.png'), 'original')
    await expect(importFile(root, '', 'shot.png', Buffer.from('new'))).rejects.toThrow(/already exists/)
    expect(readFileSync(join(root, 'shot.png'), 'utf8')).toBe('original')
  })

  it('rejects when the destination is not a folder', async () => {
    writeFileSync(join(root, 'a.ts'), 'x')
    await expect(importFile(root, 'a.ts', 'b.ts', Buffer.from('y'))).rejects.toThrow(/not a folder/)
  })

  it('rejects when the destination is outside the project', async () => {
    await expect(importFile(root, '..', 'evil.txt', Buffer.from('x'))).rejects.toThrow(/outside the project/)
  })

  it('refuses on Windows a name Windows does not take as a file\'s, and writes nothing', async () => {
    const windows = process.platform === 'win32' ? [undefined, 'win32' as const] : ['win32' as const]
    for (const platform of windows) {
      for (const bad of ['nul', 'aux.c', 'nul .txt', 'CONOUT$', 'notes.', 'notes ', 'notes.txt:payload']) {
        await expect(importFile(root, '', bad, Buffer.from('x'), platform), bad).rejects.toThrow(/Windows/)
      }
    }
    expect(readdirSync(root)).toEqual([])
    if (process.platform !== 'win32') expect(await importFile(root, '', 'notes.', Buffer.from('x'), 'linux')).toEqual({ path: 'notes.' })
  })
})

describe('resolveExisting — the absolute path handed to the shell', () => {
  it('gives the absolute path of a file that exists', async () => {
    writeFileSync(join(root, 'a.ts'), 'x')
    expect(await resolveExisting(root, 'a.ts')).toBe(realpathSync.native(join(root, 'a.ts')))
  })

  it('rejects a file that does not exist', async () => {
    await expect(resolveExisting(root, 'gone.ts')).rejects.toThrow(/no longer there/)
  })

  it('rejects outside the project (so the trash never swallows someone else\'s file)', async () => {
    await expect(resolveExisting(root, '../..')).rejects.toThrow(/outside the project/)
  })
})

describe('resolveEntry — the entry itself, for the trash', () => {
  itSymlink('gives a link as the link: to the project folder, above it, to a file or a folder', async () => {
    const real = realpathSync.native(root)
    writeFileSync(join(root, 'a.ts'), 'x')
    mkdirSync(join(root, 'src'))
    linkDir('.', join(root, 'old-build'))
    linkDir('..', join(root, 'up'))
    symlinkSync(join(root, 'a.ts'), join(root, 'alias.ts'))
    linkDir(join(root, 'src'), join(root, 'src-link'))
    for (const name of ['old-build', 'up', 'alias.ts', 'src-link']) expect(await resolveEntry(root, name), name).toBe(join(real, name))
  })

  it('refuses the project folder itself, however the path spells it', async () => {
    mkdirSync(join(root, 'a'))
    for (const rel of ['', '.', 'a/..', './a/../.']) {
      await expect(resolveEntry(root, rel)).rejects.toThrow(/project folder itself/)
    }
  })

  it('still refuses a path outside the project, a folder link in the middle that leaves it, and a missing entry', async () => {
    await expect(resolveEntry(root, '../x')).rejects.toThrow(/outside the project/)
    linkDir(outsideDir(), join(root, 'out'))
    await expect(resolveEntry(root, 'out/anything')).rejects.toThrow(/outside the project/)
    await expect(resolveEntry(root, 'gone.ts')).rejects.toThrow(/no longer there/)
  })
})

describe('resolveTarget — what an entry is, for reveal and open', () => {
  itSymlink('follows a link inside the project, and refuses one to the project folder', async () => {
    writeFileSync(join(root, 'AGENTS.md'), 'x')
    symlinkSync('AGENTS.md', join(root, 'CLAUDE.md'))
    linkDir('.', join(root, 'old-build'))
    expect(await resolveTarget(root, 'CLAUDE.md')).toBe(await resolveExisting(root, 'AGENTS.md'))
    await expect(resolveTarget(root, 'old-build')).rejects.toThrow(/project folder itself/)
    await expect(resolveTarget(root, '')).rejects.toThrow(/project folder itself/)
  })
})

describe('a .. past a symlink cannot split the guard from the syscall (#119)', () => {
  let outside = ''

  beforeEach(() => {
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'cc-outside-')))
    extraDirs.push(outside)
    writeFileSync(join(outside, 'SECRET.txt'), 'outside')
    mkdirSync(join(root, 'sub', 'deep'), { recursive: true })
    mkdirSync(join(root, 'sub', 'evil'))
    linkDir(join(root, 'sub', 'deep'), join(root, 'link'))
    linkDir(outside, join(root, 'evil'))
  })

  it('cannot be listed', async () => {
    await expect(listDir(root, boundGit(root), 'link/../evil')).rejects.toThrow(/outside the project/i)
  })

  it('cannot be read', async () => {
    await expect(readTextFile(root, 'link/../evil/SECRET.txt')).rejects.toThrow(/outside the project/i)
  })

  it('cannot be created inside it', async () => {
    await expect(importFile(root, 'link/../evil', 'planted.txt', Buffer.from('x'))).rejects.toThrow(
      /outside the project/i,
    )
  })

  it('a project file cannot be moved there', async () => {
    writeFileSync(join(root, 'mine.txt'), 'mine')
    await expect(moveEntry(root, 'mine.txt', 'link/../evil')).rejects.toThrow(/outside the project/i)
    expect(readFileSync(join(root, 'mine.txt'), 'utf8')).toBe('mine')
  })

  it('a path leaving the root is still blocked even after folding', async () => {
    await expect(listDir(root, boundGit(root), '../')).rejects.toThrow(/outside the project/i)
    await expect(listDir(root, boundGit(root), 'sub/../../')).rejects.toThrow(/outside the project/i)
  })

  it('a .. that stays inside still works as usual', async () => {
    writeFileSync(join(root, 'a.txt'), 'inside')
    await expect(readTextFile(root, 'sub/../a.txt')).resolves.toBeTruthy()
  })
})

function twoNamesApartByCase(): { project: string; sibling: string } | null {
  const top = realpathSync.native(outsideDir())
  if (process.platform === 'win32') spawnSync('fsutil.exe', ['file', 'setCaseSensitiveInfo', top, 'enable'])
  const project = join(top, 'proj')
  const sibling = join(top, 'Proj')
  mkdirSync(join(project, 'sub'), { recursive: true })
  if (existsSync(sibling)) return null
  mkdirSync(sibling)
  writeFileSync(join(project, 'mine.txt'), 'mine')
  writeFileSync(join(sibling, 'theirs.txt'), 'theirs')
  return { project, sibling }
}

const itApartByCase = (name: string, fn: (folders: { project: string; sibling: string }) => Promise<void>) =>
  it(name, (ctx) => {
    const folders = twoNamesApartByCase()
    return folders ? fn(folders) : ctx.skip('this disk keeps no two names that differ only in case')
  })

describe('a project beside a folder whose name differs only in case', () => {
  itApartByCase('Given a path that names the sibling When it is listed, written or moved Then only the project itself is ever used', async ({ project, sibling }) => {
    const listed = await listDir(project, boundGit(project), '../Proj').catch(() => [])
    expect(listed.map((e) => e.name)).not.toContain('theirs.txt')
    await moveEntry(project, '../Proj/theirs.txt', 'sub').catch(() => undefined)
    await moveEntry(project, 'mine.txt', '../Proj').catch(() => undefined)
    await expect(readTextFile(project, '../Proj/theirs.txt')).rejects.toThrow()
    await expect(importFile(project, '../Proj', 'planted.txt', Buffer.from('x'))).rejects.toThrow(/outside the project/i)
    expect(readdirSync(project).sort()).toEqual(['mine.txt', 'sub'])
    expect(readdirSync(sibling)).toEqual(['theirs.txt'])
  })

  itApartByCase('Given two folders in the project that differ only in case When one is moved into the other Then it is not taken for itself', async ({ project }) => {
    const top = join(project, '..')
    await expect(moveEntry(top, 'Proj', 'proj/sub')).resolves.toEqual({ path: 'proj/sub/Proj', moved: true })
    expect(existsSync(join(project, 'sub', 'Proj', 'theirs.txt'))).toBe(true)
  })

  itApartByCase('Given a link in the project to the sibling When anything goes through it Then it is refused and nothing is written', async ({ project, sibling }) => {
    linkDir(sibling, join(project, 'link'))
    await expect(listDir(project, boundGit(project), 'link')).rejects.toThrow(/outside the project/i)
    await expect(readTextFile(project, 'link/theirs.txt')).rejects.toThrow(/outside the project/i)
    await expect(importFile(project, 'link', 'planted.txt', Buffer.from('x'))).rejects.toThrow(/outside the project/i)
    await expect(moveEntry(project, 'mine.txt', 'link')).rejects.toThrow(/outside the project/i)
    await expect(prepareCopyTarget(project, 'link/new/.env')).rejects.toThrow(/outside the project/i)
    await expect(resolveEntry(project, 'link/theirs.txt')).rejects.toThrow(/outside the project/i)
    await expect(assertCreatePath(project, 'link/new.txt')).rejects.toThrow(/outside the project/i)
    expect(() => assertExistingPathSync(project, 'link/theirs.txt')).toThrow(/outside the project/i)
    expect(readdirSync(sibling)).toEqual(['theirs.txt'])
  })

  itApartByCase('Given a copied tree with a link to the sibling When escaping links are dropped Then that one goes and the rest stays', async ({ project, sibling }) => {
    linkDir(sibling, join(project, 'away'))
    linkDir(join(sibling, 'not-yet'), join(project, 'later'))
    linkDir(join(project, 'sub'), join(project, 'kept'))
    expect((await dropEscapingLinks(project, project)).sort()).toEqual(['away', 'later'])
    expect(lstatSync(join(project, 'kept')).isSymbolicLink()).toBe(true)
    await expect(dropEscapingLinks(project, sibling)).rejects.toThrow(/outside the project/i)
  })

  itApartByCase('Given a project with links to the sibling When it is copied Then nothing of the sibling comes along', async ({ project, sibling }) => {
    const copy = outsideDir()
    mkdirSync(join(sibling, 'sub'))
    symlinkSync(join(sibling, 'theirs.txt'), join(project, 'file'))
    linkDir(join(sibling, 'sub'), join(project, 'folder'))
    await copyTree(project, copy, { clone: async () => false })
    linkDir(join(sibling, 'sub'), join(copy, 'late'))

    expect(await dropEscapingLinks(copy, copy, project)).toContain('late')
    expect(readdirSync(copy).sort()).toEqual(['mine.txt', 'sub'])
  })
})

describe('links left in a copied tree', () => {
  it('a broken link is judged by where the links on its way lead', async () => {
    const outside = outsideDir()
    mkdirSync(join(root, 'copied'))
    linkDir(outside, join(root, 'hop'))
    linkDir(join(root, 'hop', 'not-yet'), join(root, 'copied', 'later'))

    expect(await dropEscapingLinks(root, join(root, 'copied'))).toEqual([join('copied', 'later')])
  })

  itSymlink.skipIf(process.platform === 'win32')('a .. in a broken link is taken from the folder the link before it leads to', async () => {
    const outside = outsideDir()
    mkdirSync(join(outside, 'deep'))
    mkdirSync(join(root, 'copied'))
    linkDir(join(outside, 'deep'), join(root, 'hop'))
    symlinkSync('../hop/../not-yet', join(root, 'copied', 'later'))

    expect(await dropEscapingLinks(root, join(root, 'copied'))).toEqual([join('copied', 'later')])
  })

  itSymlink('a broken link is judged by the text it points to too — becoming a window the moment its target comes to exist', async () => {
    const outside = outsideDir()
    symlinkSync(join(outside, 'not-yet'), join(root, 'later'))
    symlinkSync('also-not-yet', join(root, 'inside-later'))

    expect(await dropEscapingLinks(root, root)).toEqual(['later'])
    expect(() => lstatSync(join(root, 'later'))).toThrow()
    expect(lstatSync(join(root, 'inside-later')).isSymbolicLink()).toBe(true)
  })

  it('leads a link into the folder the tree was copied from to the same place in the copy, as macOS\'s clone keeps it as written (#1708)', async () => {
    const project = outsideDir()
    mkdirSync(join(project, 'pkg'))
    mkdirSync(join(root, 'pkg'))
    linkDir(join(project, 'pkg'), join(root, 'dep'))
    linkDir(outsideDir(), join(root, 'away'))

    expect(await dropEscapingLinks(root, root, project)).toEqual(['away'])
    expect(realpathSync.native(join(root, 'dep'))).toBe(realpathSync.native(join(root, 'pkg')))
    expect(() => lstatSync(join(root, 'away'))).toThrow()
  })

  it('never walks into a link — never gets caught in a cycle', async () => {
    mkdirSync(join(root, 'a'))
    linkDir(join(root, 'a'), join(root, 'a', 'self'))

    await expect(dropEscapingLinks(root, root)).resolves.toEqual([])
  })

  it('creates nothing and writes nothing when the destination\'s parent is a link', async () => {
    const outside = outsideDir()
    linkDir(outside, join(root, 'out'))

    await expect(prepareCopyTarget(root, 'out/app.env')).rejects.toThrow(/outside the project/i)
    expect(existsSync(join(outside, 'app.env'))).toBe(false)
  })

  it('creates a missing parent — writing `sub/.env` in a list is an ordinary thing to do', async () => {
    const dst = await prepareCopyTarget(root, 'sub/deeper/.env')

    expect(dst).toBe(join(root, 'sub', 'deeper', '.env'))
    expect(existsSync(join(root, 'sub', 'deeper'))).toBe(true)
  })
})
