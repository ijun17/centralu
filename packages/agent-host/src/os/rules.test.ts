import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { forAll, type Rng } from '../property.test-helpers.js'
import { name, recase, sameOnNtfs } from './property.test-helpers.js'
import {
  envValue,
  expandHome,
  tildePath,
  fileUrlToPath,
  findOnPath,
  foldCase,
  isInside,
  pathKey,
  pathRules,
  wslDrives,
  pathRulesFrom,
  pathToFileUrl,
  programCandidates,
  samePath,
  signalRefusal,
  startFolderRefusal,
  storedTimeNs,
  systemTool,
  rmSyncImplementation,
  timePrecision,
  traitsOf,
  type OsFamily,
} from './rules.js'
import { INSIDE_CASES } from './inside-cases.test-helpers.js'

const FAMILIES: OsFamily[] = ['windows', 'posix']

function absolute(r: Rng, family: OsFamily, depth = r.int(0, 5)): string {
  const names = Array.from({ length: depth }, () => name(r))
  return family === 'windows'
    ? win32.join(`${r.pick(['C', 'c', 'D'])}:\\`, ...names)
    : posix.join('/', ...names)
}

function respelled(r: Rng, p: string, family: OsFamily): string {
  let s = p
  if (family === 'windows') s = [...s].map((c) => (c === '\\' && r.bool() ? '/' : c)).join('')
  if (r.bool()) s += family === 'windows' ? r.pick(['\\', '/']) : '/'
  if (r.bool(0.3)) s = pathRules(family).join(s, '.')
  return s
}

describe('paths by the family’s rules', () => {
  for (const family of FAMILIES) {
    it(`${family}: a path is the same path however its separators, trailing separator and dots are written`, () => {
      forAll(
        (r) => {
          const p = absolute(r, family)
          return { p, q: respelled(r, p, family) }
        },
        ({ p, q }) => {
          expect(samePath(p, q, family)).toBe(true)
          expect(pathKey(p, family)).toBe(pathKey(q, family))
        },
      )
    })

    it(`${family}: another case is the same path only on Windows`, () => {
      forAll(
        (r) => {
          const p = absolute(r, family, r.int(1, 5))
          return { p, q: recase(r, p) }
        },
        ({ p, q }) => expect(samePath(p, q, family)).toBe(family === 'windows' || p === q),
      )
    })

    it(`${family}: inside by segment: a path under the root is inside, a sibling that only starts the same is not`, () => {
      forAll(
        (r) => {
          const root = absolute(r, family, r.int(1, 4))
          const below = Array.from({ length: r.int(0, 4) }, () => name(r))
          return {
            root,
            child: pathRules(family).join(root, ...below),
            sibling: `${root}${r.pick(['-old', 'x', '.bak', ' 2'])}`,
            below: below.length,
          }
        },
        ({ root, child, sibling, below }) => {
          expect(isInside(root, child, family)).toBe(true)
          expect(isInside(root, sibling, family)).toBe(false)
          expect(isInside(child, root, family)).toBe(below === 0)
        },
      )
    })

    it(`${family}: inside ignores case on Windows only`, () => {
      forAll(
        (r) => {
          const root = absolute(r, family, r.int(1, 4))
          return { root, child: pathRules(family).join(recase(r, root), name(r)) }
        },
        ({ root, child }) => {
          const sameCase = pathRules(family).dirname(child) === root
          expect(isInside(root, child, family)).toBe(family === 'windows' || sameCase)
        },
      )
    })

    it(`${family}: a path's file URL leads back to the path`, () => {
      forAll(
        (r) => absolute(r, family, r.int(0, 5)),
        (p) => expect(fileUrlToPath(pathToFileUrl(p, family), family)).toBe(pathRules(family).resolve(p)),
      )
    })
  }

  it('windows: two names are one path exactly when NTFS reads them as one (not by JavaScript case)', () => {
    const groups = [
      ['k', 'K', '\u212a'],
      ['ı', 'I'],
      ['ß', 'S'],
      ['µ', '\u039c'],
      ['é', 'É', 'e'],
      ['a', 'A'],
    ]
    const confuse = (r: Rng, s: string) =>
      [...s].map((c) => r.pick(groups.find((g) => g.includes(c)) ?? [c])).join('')
    forAll(
      (r) => {
        const a = name(r)
        return { a, b: confuse(r, a) }
      },
      ({ a, b }) => {
        expect(samePath(`C:\\d\\${a}`, `C:\\d\\${b}`, 'windows')).toBe(sameOnNtfs(a, b))
        expect(isInside(`C:\\d\\${a}`, `C:\\d\\${b}\\x`, 'windows')).toBe(sameOnNtfs(a, b))
        expect(samePath(`/d/${a}`, `/d/${b}`, 'posix')).toBe(a === b)
      },
    )
    expect(foldCase('ß', 'windows')).toBe('ß')
    expect(
      ['_', 'a', 'Z'].sort((x, y) => (foldCase(x, 'windows') < foldCase(y, 'windows') ? -1 : 1)),
    ).toEqual(['a', 'Z', '_'])
  })

  it('relative paths resolve from the working folder given, not from the process running the tests', () => {
    expect(pathKey('rel', 'windows', 'D:\\work')).toBe(pathKey('D:\\work\\rel', 'windows'))
    expect(isInside('/work', 'rel', 'posix', '/work')).toBe(true)
    const p = pathRulesFrom('windows', () => 'D:\\work')
    expect(p.resolve('rel')).toBe('D:\\work\\rel')
    expect(p.relative('a', 'D:\\work\\a\\b')).toBe('b')
    expect(pathRulesFrom('posix', () => '/work').resolve('rel')).toBe('/work/rel')
  })

  it.each(INSIDE_CASES)('$family: $path in $root is $rel', ({ root, path, family, rel }) => {
    expect(isInside(root, path, family)).toBe(rel !== null)
  })
})

describe('a leading ~ by the family’s rules', () => {
  it.each([
    ['posix', '~', '/home/me', '/home/me'],
    ['posix', '~/a/b', '/home/me', '/home/me/a/b'],
    ['posix', '~/', '/home/me', '/home/me'],
    ['posix', '~//etc', '/home/me', '/home/me/etc'],
    ['posix', '~\\a', '/home/me', null],
    ['posix', '~me/a', '/home/me', null],
    ['posix', 'a/~/b', '/home/me', null],
    ['windows', '~', 'C:\\Users\\me', 'C:\\Users\\me'],
    ['windows', '~\\a\\b', 'C:\\Users\\me', 'C:\\Users\\me\\a\\b'],
    ['windows', '~/a/b', 'C:\\Users\\me', 'C:\\Users\\me\\a\\b'],
    ['windows', '~\\\\server\\share', 'C:\\Users\\me', 'C:\\Users\\me\\server\\share'],
    ['windows', '~me', 'C:\\Users\\me', null],
  ] as const)('%s: %s', (family, path, home, expected) => {
    expect(expandHome(path, home, family)).toBe(expected)
  })

  it.each([
    ['posix', '/home/me/a/b', '/home/me', '~/a/b'],
    ['posix', '/home/me', '/home/me/', '~'],
    ['posix', '/home/meg/a', '/home/me', '/home/meg/a'],
    ['posix', '/a', '', '/a'],
    ['posix', '~/a', '/', '~/a'],
    ['windows', 'c:\\users\\Me\\a', 'C:\\Users\\me', '~\\a'],
    ['windows', 'D:\\a', 'C:\\Users\\me', 'D:\\a'],
  ] as const)('%s: %s is written from the home folder', (family, path, home, expected) => {
    expect(tildePath(path, home, family)).toBe(expected)
  })
})

describe('the environment and PATH by the family’s rules', () => {
  it('windows reads a variable in any case, an exact name first; posix only by its own name', () => {
    forAll(
      (r) => ({ asked: recase(r, 'Path'), value: name(r) }),
      ({ asked, value }) => {
        expect(envValue({ PATH: value }, asked, 'windows')).toBe(value)
        expect(envValue({ PATH: value }, asked, 'posix')).toBe(asked === 'PATH' ? value : undefined)
      },
    )
    expect(envValue({ Path: 'a', PATH: 'b' }, 'PATH', 'windows')).toBe('b')
  })

  it('finds a tool in the first folder of PATH that has it, by PATHEXT in its order on Windows', () => {
    forAll(
      (r) => {
        const folders = Array.from({ length: r.int(1, 4) }, (_, i) => `C:\\bin${i}`)
        const present = new Set<string>()
        for (const f of folders)
          for (const ext of ['.exe', '.cmd', '', '.ps1'])
            if (r.bool(0.3)) present.add(win32.join(f, `tool${ext}`).toLowerCase())
        return {
          folders,
          present: [...present],
          pathExt: r.pick(['.COM;.EXE;.BAT;.CMD', '.CMD;.EXE', undefined]),
        }
      },
      ({ folders, present, pathExt }) => {
        const exts = (pathExt ?? '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.toLowerCase())
        let want: string | null = null
        for (const f of folders) {
          for (const ext of exts) {
            const c = win32.join(f, `tool${ext}`)
            if (!want && present.includes(c.toLowerCase())) want = c
          }
        }
        const env = { Path: folders.join(';'), ...(pathExt ? { PATHEXT: pathExt } : {}) }
        expect(findOnPath('tool', env, 'windows', (p) => present.includes(p.toLowerCase()))).toBe(want)
      },
    )
  })

  it('reads SystemRoot in any case, and never a relative one (#428)', () => {
    expect(systemTool(['taskkill.exe'], { systemroot: 'D:\\Win' })).toBe('D:\\Win\\System32\\taskkill.exe')
    expect(systemTool(['taskkill.exe'], { SYSTEMROOT: 'Win' })).toBe('C:\\Windows\\System32\\taskkill.exe')
  })

  it('a file URL with an encoded backslash is refused on Windows only, as Node refuses it', () => {
    expect(() => fileUrlToPath('file:///C:/a%5cb', 'windows')).toThrow(
      expect.objectContaining({ code: 'ERR_INVALID_FILE_URL_PATH' }),
    )
    expect(() => fileUrlToPath('file:///C:/a%5Cb', 'windows')).toThrow(
      expect.objectContaining({ code: 'ERR_INVALID_FILE_URL_PATH' }),
    )
    expect(fileUrlToPath('file:///a%5cb', 'posix')).toBe('/a\\b')
  })

  it('a start on Windows tries .com and .exe after a path, and the path as written only when it has an extension', () => {
    expect(programCandidates('C:\\bin\\node', 'windows')).toEqual(['C:\\bin\\node.com', 'C:\\bin\\node.exe'])
    expect(programCandidates('C:\\bin\\a.foo', 'windows')).toEqual([
      'C:\\bin\\a.foo',
      'C:\\bin\\a.foo.com',
      'C:\\bin\\a.foo.exe',
    ])
    expect(programCandidates('/usr/bin/node', 'posix')).toEqual(['/usr/bin/node'])
  })

  it('never searches a relative PATH folder on Windows, and reads a quoted one', () => {
    const there = new Set(['C:\\Program Files\\Git\\cmd\\git.exe', 'repo\\git.exe'])
    expect(
      findOnPath('git', { PATH: 'repo;"C:\\Program Files\\Git\\cmd"' }, 'windows', (p) => there.has(p)),
    ).toBe('C:\\Program Files\\Git\\cmd\\git.exe')
    expect(findOnPath('git', { PATH: '/usr/bin:/bin' }, 'posix', (p) => p === '/bin/git')).toBe('/bin/git')
  })

  it("under WSL, skips a Windows drive's folders for a tool, and finds a .exe asked for by name there (#2366)", () => {
    const PATH = '/usr/local/bin:/mnt/c/Users/me/AppData/Roaming/npm:/mnt/c/WINDOWS/system32:/windir/d/tools'
    const there = new Set(['/mnt/c/Users/me/AppData/Roaming/npm/opencode', '/mnt/c/WINDOWS/system32/clip.exe', '/windir/d/tools/codex'])
    const find = (name: string, drives: string | null) => findOnPath(name, { PATH }, 'posix', (p) => there.has(p), { windowsDrives: drives })
    expect(find('opencode', null)).toBe('/mnt/c/Users/me/AppData/Roaming/npm/opencode')
    expect(find('opencode', '/mnt/')).toBeNull()
    expect(find('clip.exe', '/mnt/')).toBe('/mnt/c/WINDOWS/system32/clip.exe')
    expect(find('codex', '/mnt/')).toBe('/windir/d/tools/codex')
    expect(find('codex', '/windir/')).toBeNull()
    there.add('/usr/local/bin/opencode')
    expect(find('opencode', '/mnt/')).toBe('/usr/local/bin/opencode')
    const first = (PATH: string, drives: string) => findOnPath('tool', { PATH }, 'posix', () => true, { windowsDrives: drives })
    expect(first('/c/npm:/usr/bin', '/')).toBe('/usr/bin/tool')
    expect(first('/mnt/c:/mnt/wsl/bin', '/mnt/')).toBe('/mnt/wsl/bin/tool')
    expect(first('/c/npm:/mnt/data/bin', '/')).toBe('/mnt/data/bin/tool')
  })

  it("reads WSL's drive folder from the kernel's release and wsl.conf's [automount] root, /mnt/ when it names none", () => {
    const wsl2 = '5.15.167.4-microsoft-standard-WSL2'
    const conf = (...lines: string[]) => lines.join('\n')
    expect(wslDrives('6.8.0-45-generic', null)).toBeNull()
    expect(wslDrives(null, conf('[automount]', 'root = /windir/'))).toBeNull()
    expect(wslDrives(wsl2, null)).toBe('/mnt/')
    expect(wslDrives('4.4.0-19041-Microsoft', '')).toBe('/mnt/')
    expect(wslDrives(wsl2, conf('[boot]', 'systemd=true'))).toBe('/mnt/')
    expect(wslDrives(wsl2, conf('[boot]', 'systemd=true', '', '[automount]', 'enabled = true', 'root = /windir/', 'options = "metadata"'))).toBe('/windir/')
    expect(wslDrives(wsl2, '[automount]\r\nroot="/drives" # mounted here\r\n')).toBe('/drives/')
    expect(wslDrives(wsl2, conf('[network]', 'root = /not-this/', '[automount]', 'enabled = false'))).toBe('/mnt/')
    expect(wslDrives(wsl2, conf('[automount] # drives', 'root = "/mnt/my drives"'))).toBe('/mnt/my drives/')
    expect(wslDrives(wsl2, conf('[automount]', 'root = /first/', '[boot]', '[automount]', 'root = /last/'))).toBe('/last/')
  })
})

describe('signals by family', () => {
  it('Windows sends TERM, KILL, INT and QUIT, refuses the other names it knows, and does not know the rest', () => {
    expect(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGQUIT'].map((s) => signalRefusal(s, 'windows'))).toEqual([
      null,
      null,
      null,
      null,
    ])
    expect(['SIGHUP', 'SIGBREAK', 'SIGWINCH', 'SIGABRT'].map((s) => signalRefusal(s, 'windows'))).toEqual([
      'ENOSYS',
      'ENOSYS',
      'ENOSYS',
      'ENOSYS',
    ])
    expect(['SIGUSR1', 'SIGSTOP', 'SIGPIPE', 'SIGNOPE'].map((s) => signalRefusal(s, 'windows'))).toEqual(
      Array(4).fill('ERR_UNKNOWN_SIGNAL'),
    )
    expect(['SIGHUP', 'SIGUSR1', 'SIGSTOP', 'SIGCHLD'].map((s) => signalRefusal(s, 'posix'))).toEqual([
      null,
      null,
      null,
      null,
    ])
    expect(signalRefusal('SIGBREAK', 'posix')).toBe('ERR_UNKNOWN_SIGNAL')
  })
})

describe('the questions named for what differs', () => {
  it('are answered once per family', () => {
    expect(traitsOf('windows')).toEqual({
      foldsPathCase: true,
      hasProcessGroups: false,
      locksRunningPrograms: true,
      locksWatchedFolders: true,
      cpKeepsLinks: false,
      clonesFiles: false,
      measuresWithDu: false,
      hasPs: false,
      modesGuardFiles: false,
      hasWindowsFileNames: true,
    })
    const posixTraits = traitsOf('posix')
    for (const [k, v] of Object.entries(traitsOf('windows')))
      if (k !== 'clonesFiles') expect(posixTraits[k as keyof typeof posixTraits], k).toBe(!v)
  })
})

describe('Windows path forms Win32 opens as one path', () => {
  it('the \\\\?\\ form of a path is the plain path; a name ending in a dot or a space is a name of its own, as Node opens it', () => {
    expect(samePath('\\\\?\\C:\\x', 'C:\\x', 'windows')).toBe(true)
    expect(samePath('\\\\?\\c:\\X\\y', 'C:\\x\\Y', 'windows')).toBe(true)
    expect(samePath('\\\\?\\C:', 'C:\\', 'windows')).toBe(true)
    expect(samePath('\\\\?\\UNC\\s\\sh\\x', '\\\\s\\sh\\x', 'windows')).toBe(true)
    expect(samePath('\\\\?\\unc\\s\\sh', '\\\\s\\sh', 'windows')).toBe(true)
    expect(isInside('\\\\?\\C:\\x', 'C:\\x\\y', 'windows')).toBe(true)
    expect(samePath('C:\\x\\y.', 'C:\\x\\y', 'windows')).toBe(false)
    expect(isInside('C:\\work\\proj', 'C:\\work\\proj.\\secret', 'windows')).toBe(false)
    expect(isInside('C:\\work\\proj', 'C:\\work\\proj \\secret', 'windows')).toBe(false)
  })
})

describe("a folder a program may not start in: Windows would take its neighbour's", () => {
  const same = (path: string) => path
  const missing = () => {
    throw new Error('ENOENT')
  }

  it('names the first folder on the path that Windows shortens, the last one or not, there or not', () => {
    for (const [cwd, name] of [
      ['C:\\x\\sub.', 'sub.'],
      ['C:\\x\\sub ', 'sub '],
      ['C:\\x\\sub.\\in', 'sub.'],
      ['C:/x/sub /in/', 'sub '],
      ['C:\\x\\...', '...'],
      ['\\\\?\\C:\\x\\sub.', 'sub.'],
      ['\\\\server\\share\\sub.', 'sub.'],
      ['sub.', 'sub.'],
    ] as const) {
      expect(startFolderRefusal(cwd, 'windows', same), cwd).toContain(`at the end of "${name}"`)
      expect(startFolderRefusal(cwd, 'windows', missing), cwd).toContain(`at the end of "${name}"`)
      expect(startFolderRefusal(cwd, 'posix', same), cwd).toBeNull()
    }
  })

  it('follows a link or a short name to the folder it leads to, and still reads the name of the link itself', () => {
    expect(startFolderRefusal('C:\\x\\link.', 'windows', () => 'C:\\x\\target')).toContain('"link."')
    expect(startFolderRefusal('C:\\x\\SUB~1', 'windows', () => 'C:\\x\\sub.')).toContain('"sub."')
    expect(startFolderRefusal('C:\\x\\SUB~1', 'windows', () => 'C:\\x\\sub-folder')).toBeNull()
  })

  it('leaves every other folder alone: dots before the end, the steps . and .., a server named with a dot at its end', () => {
    for (const cwd of ['C:\\', 'C:\\x\\.git', 'C:\\x\\a.b c\\d', 'C:\\x\\.\\y\\..', '.', '..\\y', '\\\\host.example.\\share\\x'])
      expect(startFolderRefusal(cwd, 'windows', same), cwd).toBeNull()
  })
})

describe('how rmSync is made: Node 23 moved it to C++, which changes the code of a busy folder', () => {
  it('is JavaScript through Node 22 and native from Node 23', () => {
    expect(
      ['20.19.0', '22.23.4', '23.11.1', '24.22.1', '26.12.1'].map((v) => rmSyncImplementation(v)),
    ).toEqual(['js', 'js', 'native', 'native', 'native'])
  })
})

describe('how finely a file time is kept: libuv decides, with the OS family', () => {
  it('windows cuts to microseconds on every libuv; POSIX (macOS too) until libuv 1.52.0', () => {
    expect(['1.51.0', '1.52.1', '1.53.0'].map((uv) => timePrecision('windows', uv))).toEqual([
      'microsecond',
      'microsecond',
      'microsecond',
    ])
    expect(
      ['1.50.0', '1.51.0', '1.52.0', '1.52.1', '1.53.0', '2.0.0'].map((uv) => timePrecision('posix', uv)),
    ).toEqual(['microsecond', 'microsecond', 'nanosecond', 'nanosecond', 'nanosecond', 'nanosecond'])
  })

  it('a time is stored cut or whole as that precision says', () => {
    const t = 1_700_000_000 + 0.123456789
    expect(storedTimeNs(t, 'posix', 'microsecond')).toBe(1700000000123456000n)
    expect(storedTimeNs(t, 'posix', 'nanosecond')).toBe(1700000000123456716n)
    expect(storedTimeNs(new Date(1700000000123), 'posix', 'nanosecond')).toBe(1700000000122999906n)
    expect(storedTimeNs(t, 'windows')).toBe(1700000000123456000n)
  })
})
