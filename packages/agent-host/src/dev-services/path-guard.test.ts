import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, posix, win32 } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertCreatePath, assertExistingPath, assertExistingPathSync, folderMissing, pathParts, UnsafePathError } from './path-guard.js'

describe('a folder that is missing', () => {
  it('is one that is not there or is no folder, never one that could not be asked', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cc-missing-'))
    writeFileSync(join(root, 'file'), '')
    expect(await Promise.all([root, join(root, 'gone'), join(root, 'file'), join(root, 'file', 'in'), `${root}\0`].map(folderMissing))).toEqual([false, true, true, true, false])
    rmSync(root, { recursive: true })
  })
})

describe('path segments under Windows rules', () => {
  const root = 'C:\\Users\\me\\proj'

  it('a path inside the project splits on either separator', () => {
    expect(pathParts(root, 'src\\a.ts', win32)).toEqual(['src', 'a.ts'])
    expect(pathParts(root, 'src/deep/b.ts', win32)).toEqual(['src', 'deep', 'b.ts'])
  })

  it('a path on another drive is refused, not walked as the segments D: and secret', () => {
    expect(() => pathParts(root, 'D:\\secret', win32)).toThrow(UnsafePathError)
  })

  it('a UNC path is refused, not walked as evil/share/x inside the project', () => {
    expect(() => pathParts(root, '\\\\evil\\share\\x', win32)).toThrow(UnsafePathError)
  })

  it('a path below a drive root splits as below any folder', () => {
    expect(pathParts('D:\\', 'src\\a.ts', win32)).toEqual(['src', 'a.ts'])
  })

  it('a drive-letter case difference is still the same project (Windows paths ignore case)', () => {
    expect(pathParts(root, 'c:\\users\\ME\\proj\\src\\a.ts', win32)).toEqual(['src', 'a.ts'])
  })

  it('leaving the root by .. is left for the walk to refuse, as on every OS', () => {
    expect(pathParts(root, '..\\other', win32)).toEqual(['..', 'other'])
  })
})

const shortName = (path: string) =>
  spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"for %I in ("${path}") do @echo %~sI"`], {
    windowsVerbatimArguments: true,
  }).stdout.toString().trim()

describe.skipIf(process.platform !== 'win32')('a project root spelled with a short name', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('follows a junction inside it, on the async walk and on the sync one', async () => {
    const long = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-guard-long-folder-name-')))
    dirs.push(long)
    mkdirSync(join(long, 'real'))
    writeFileSync(join(long, 'real', 'a.txt'), 'x')
    symlinkSync(join(long, 'real'), join(long, 'link'), 'junction')
    const short = shortName(long)
    expect(short, 'this volume makes short names').not.toBe(long)
    expect((await assertExistingPath(short, 'link/a.txt')).isFile()).toBe(true)
    expect(assertExistingPathSync(short, 'link/a.txt').isFile()).toBe(true)
  })

  it('takes the whole long path of what is inside it, and still refuses a junction out and a neighbor folder', async () => {
    const top = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-guard-long-folder-name-')))
    dirs.push(top)
    const [long, neighbor] = [join(top, 'project-with-a-long-name'), join(top, 'project-with-a-long-name2')]
    for (const d of [long, neighbor]) {
      mkdirSync(d)
      writeFileSync(join(d, 'a.txt'), 'x')
    }
    symlinkSync(neighbor, join(long, 'out'), 'junction')
    const short = shortName(long)
    expect(short, 'this volume makes short names').not.toBe(long)

    expect((await assertExistingPath(short, join(long, 'a.txt'))).isFile()).toBe(true)
    expect(assertExistingPathSync(short, join(long, 'a.txt')).isFile()).toBe(true)
    expect(await assertCreatePath(short, join(long, 'new.txt'))).toEqual({ exists: false })
    for (const outside of [join(long, 'out', 'a.txt'), join(neighbor, 'a.txt'), top]) {
      await expect(assertExistingPath(short, outside), outside).rejects.toThrow(UnsafePathError)
      expect(() => assertExistingPathSync(short, outside), outside).toThrow(UnsafePathError)
    }
  })
})

describe.skipIf(process.platform !== 'win32')('a junction to a volume path', () => {
  const dirs: string[] = []
  const links: string[] = []
  afterEach(() => {
    for (const l of links.splice(0)) rmdirSync(l)
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const viaVolume = (path: string) => {
    const mountvol = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'mountvol.exe')
    const volume = spawnSync(mountvol, [path.slice(0, 2), '/L'], { encoding: 'utf8' }).stdout.trim()
    expect(volume).toMatch(/^\\\\\?\\Volume\{[0-9a-f-]+\}\\$/i)
    return volume + path.slice(3)
  }
  const setup = () => {
    const top = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-guard-volume-')))
    dirs.push(top)
    const root = join(top, 'project')
    const outside = join(top, 'outside')
    mkdirSync(join(root, 'inside'), { recursive: true })
    mkdirSync(outside)
    writeFileSync(join(outside, 'secret.txt'), 'outside')
    writeFileSync(join(root, 'inside', 'a.txt'), 'inside')
    const junction = (target: string, name: string) => {
      const at = join(root, name)
      symlinkSync(viaVolume(target), at, 'junction')
      links.push(at)
      expect(lstatSync(at).isSymbolicLink()).toBe(false)
      return at
    }
    return { root, outside, junction }
  }

  it('refuses one leading outside the project, on the async walk and on the sync one, however it is spelled', async () => {
    const { root, outside, junction } = setup()
    const at = junction(outside, 'volume-link')
    const short = basename(shortName(at))
    expect(short, 'this volume makes short names').not.toBe('volume-link')
    for (const name of ['volume-link', 'VOLUME-LINK', short]) {
      await expect(assertExistingPath(root, `${name}/secret.txt`), name).rejects.toThrow(UnsafePathError)
      await expect(assertExistingPath(root, name), name).rejects.toThrow(UnsafePathError)
      expect(() => assertExistingPathSync(root, `${name}/secret.txt`), name).toThrow(UnsafePathError)
      await expect(assertCreatePath(root, `${name}/dropped.txt`), name).rejects.toThrow(UnsafePathError)
    }
  })

  it('still follows one leading inside the project', async () => {
    const { root, junction } = setup()
    junction(join(root, 'inside'), 'volume-link')
    expect((await assertExistingPath(root, 'volume-link/a.txt')).isFile()).toBe(true)
    expect(assertExistingPathSync(root, 'volume-link/a.txt').isFile()).toBe(true)
  })
})

describe('path segments under POSIX rules', () => {
  it('splits only on / (a backslash is part of a file name there)', () => {
    expect(pathParts('/home/me/proj', 'src/a\\b.ts', posix)).toEqual(['src', 'a\\b.ts'])
  })
})
