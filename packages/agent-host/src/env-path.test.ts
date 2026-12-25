import { EventEmitter } from 'node:events'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { ensureToolPath, fallbackDirs, probeLoginShell, whichTool } from './env-path.js'
import { execText } from './os/exec.js'
import { alive as isAlive } from './process.test-helpers.js'
import { removeTree, tempRoot } from './temp-dir.test-helpers.js'
import { sleepSync } from './timing.js'
import { eventually, quietFor, SLOW } from '../../../tooling/test-timing.js'

describe('CLI search path augmentation', () => {
  it('the login shell gives no folders when the computer has no room for another process', async () => {
    vi.resetModules()
    vi.doMock('node:child_process', async (importOriginal) => ({
      ...(await importOriginal<typeof import('node:child_process')>()),
      spawn: () => {
        const neverStarted = new EventEmitter()
        process.nextTick(() => neverStarted.emit('error', new Error('spawn EMFILE')))
        return neverStarted
      },
    }))
    try {
      const { probeLoginShell: probe } = await import('./env-path.js')
      expect(await probe('linux', { SHELL: process.execPath })).toEqual([])
    } finally {
      vi.doUnmock('node:child_process')
      vi.resetModules()
    }
  })

  it("finds a tool the shell knows even from the GUI app's meager PATH", async () => {
    const original = process.env.PATH
    try {
      let probe: string
      try {
        probe = execFileSync(process.env.SHELL ?? '/bin/zsh', ['-ilc', 'command -v claude || command -v pnpm'], {
          encoding: 'utf8',
          timeout: 5000,
          env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
        }).trim()
      } catch {
        return
      }
      const toolPath = probe.split('\n').find((l) => l.startsWith('/'))
      if (!toolPath) return
      const toolName = toolPath.split('/').pop()!

      process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
      expect(whichTool(toolName)).toBeNull()

      await ensureToolPath()
      expect(whichTool(toolName)).toBeTruthy()
    } finally {
      process.env.PATH = original
    }
  }, 30_000 * SLOW)

  it('does not add a path that is already present a second time', async () => {
    const original = process.env.PATH
    try {
      const { path } = await ensureToolPath()
      const dirs = path.split(delimiter)
      expect(new Set(dirs).size).toBe(dirs.length)
    } finally {
      process.env.PATH = original
    }
  })

  it('a PATH with as many duplicates as new folders still gets the new folders, once each', async () => {
    const original = process.env.PATH
    try {
      process.env.PATH = ''
      const added = (await ensureToolPath()).path.split(delimiter).filter(Boolean)
      if (added.length < 2) return
      const inherited = [added[0]!, ...added.slice(0, -1)]
      process.env.PATH = inherited.join(delimiter)
      const dirs = (await ensureToolPath()).path.split(delimiter)
      expect(dirs).toContain(added.at(-1))
      expect(new Set(dirs).size).toBe(dirs.length)
    } finally {
      process.env.PATH = original
    }
  })

  it('whichTool returns the actual executable path (the same job as `which`)', async () => {
    await ensureToolPath()
    const found = whichTool('node')
    expect(found).toBeTruthy()
    expect((await execText(found!, ['--version'], { timeoutMs: 30_000 })).stdout).toMatch(/^v\d+/)
  })

  it('a nonexistent tool is null (so the caller can decide the guidance text)', () => {
    expect(whichTool('this-tool-does-not-exist')).toBeNull()
  })
})

describe('the PATH a launcher that asked the login shell hands over (#3188)', () => {
  const folder = (name: string) => (process.platform === 'win32' ? `C:\\${name}` : `/${name}`)
  const withPath = async (body: () => Promise<void>) => {
    const saved = { PATH: process.env.PATH, SHELL: process.env.SHELL }
    try {
      process.env.PATH = [folder('usr'), folder('bin')].join(delimiter)
      process.env.SHELL = folder('no-such-shell')
      await body()
    } finally {
      process.env.PATH = saved.PATH
      process.env.SHELL = saved.SHELL
    }
  }

  it('is added as the answer of the shell is, the folders already there first, and stays the answer', () =>
    withPath(async () => {
      const handed = ['mine', 'bin', 'other', 'mine'].map(folder)
      const all = ['usr', 'bin', 'mine', 'other'].map(folder).join(delimiter)
      const asked = ensureToolPath(handed.join(delimiter))
      expect(process.env.PATH).toBe(all)
      expect(await asked).toEqual({ path: all, source: 'shell', shell: handed })
      expect((await ensureToolPath(handed.join(delimiter))).source).toBe('unchanged')
    }))
})

describe.skipIf(process.platform === 'win32')('the login-shell probe', () => {
  let dir = ''
  beforeAll(() => void (dir = tempRoot('cc-probe-')))
  afterAll(() => removeTree(dir))
  function shell(name: string, body: string): string {
    const path = join(dir, name)
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
    return path
  }

  it('a tool only the login shell knows is found from a bare PATH', async () => {
    const tools = join(dir, 'only-the-shell-knows')
    mkdirSync(tools, { recursive: true })
    const tool = join(tools, 'cc-probe-tool')
    writeFileSync(tool, '#!/bin/sh\n')
    chmodSync(tool, 0o755)
    const saved = { PATH: process.env.PATH, SHELL: process.env.SHELL }
    try {
      process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
      process.env.SHELL = shell('knows-a-tool', `echo "noise from a .zshrc"\necho "__CC_PATH__:/usr/bin:${tools}"`)
      expect(whichTool('cc-probe-tool')).toBeNull()
      expect((await ensureToolPath()).source).toBe('shell')
      expect(whichTool('cc-probe-tool')).toBe(tool)
    } finally {
      process.env.PATH = saved.PATH
      process.env.SHELL = saved.SHELL
    }
  })

  it('a shell that never answers is cut off at the bound and the fallback is used', async () => {
    const hangs = shell('hangs', 'exec sleep 30')
    const began = Date.now()
    expect(await probeLoginShell('darwin', { SHELL: hangs }, 300)).toEqual([])
    expect(Date.now() - began).toBeLessThan(3000)
  })

  it('a shell that ignores SIGTERM is still cut off at the bound: the probe is killed, not asked', async () => {
    const ignores = shell('ignores-term', "trap '' TERM\ni=0\nwhile [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done")
    const began = Date.now()
    expect(await probeLoginShell('darwin', { SHELL: ignores }, 300)).toEqual([])
    expect(Date.now() - began).toBeLessThan(3000)
  })

  it('a shell stopped by its terminal (SIGTTOU, SIGSTOP) is cut off too', async () => {
    const stops = shell('stops', 'kill -STOP $$\necho "__CC_PATH__:/never"')
    const began = Date.now()
    expect(await probeLoginShell('linux', { SHELL: stops }, 300)).toEqual([])
    expect(Date.now() - began).toBeLessThan(3000)
  })

  it('a shell cut off at the bound takes what it started with it', async () => {
    const pidFile = join(dir, 'helper-pid')
    const starts = shell('starts-a-helper', `sleep 30 &\necho $! > "${pidFile}"\nexec sleep 30`)
    expect(await probeLoginShell('darwin', { SHELL: starts }, 2000)).toEqual([])
    const helper = Number(readFileSync(pidFile, 'utf8'))
    const left = await eventually(() => !isAlive(helper), 2_000).then(() => false, () => true)
    if (left) process.kill(helper, 'SIGKILL')
    expect(left).toBe(false)
  })

  it('reads the marked line a shell printed before it was cut off', async () => {
    const late = shell('hangs-after', `echo "__CC_PATH__:/before-the-hang"\nexec sleep 30`)
    expect(await probeLoginShell('linux', { SHELL: late }, 1000)).toEqual(['/before-the-hang'])
  })

  it('answers as soon as the marked line is there, not when the shell ends', async () => {
    const pidFile = join(dir, 'slow-to-end-pid')
    const slow = shell('slow-to-end', `echo $$ > "${pidFile}"\necho "__CC_PATH__:/at-once"\nexec sleep 30`)
    const began = Date.now()
    expect(await probeLoginShell('linux', { SHELL: slow }, 25_000)).toEqual(['/at-once'])
    expect(Date.now() - began).toBeLessThan(10_000)
    process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL')
  }, 30_000 * SLOW)

  it('waits for the whole line when it comes in two pieces', async () => {
    const pieces = shell('two-pieces', `printf '__CC_PATH__:/a:/b'\nsleep 0.3\nprintf '/c\\n'`)
    expect(await probeLoginShell('linux', { SHELL: pieces })).toEqual(['/a', '/b/c'])
  })

  it('an answer that came in time counts though the host was too busy to read it before the bound', async () => {
    const said = join(dir, 'said')
    const inTime = shell('in-time', `echo "__CC_PATH__:/in-time"\ntouch "${said}"\nexec sleep 30`)
    const asked = probeLoginShell('linux', { SHELL: inTime }, 200)
    const bound = Date.now() + 400
    const giveUp = Date.now() + 10_000
    while ((Date.now() < bound || !existsSync(said)) && Date.now() < giveUp) sleepSync(10)
    expect(await asked).toEqual(['/in-time'])
  })

  it('what an answered shell left running lives on past the bound', async () => {
    const pidFile = join(dir, 'left-pid')
    const leaves = shell('leaves-a-helper', `sleep 30 &\necho $! > "${pidFile}"\necho "__CC_PATH__:/a"`)
    expect(await probeLoginShell('linux', { SHELL: leaves }, 1000)).toEqual(['/a'])
    const helper = Number(readFileSync(pidFile, 'utf8'))
    await quietFor(1500)
    const lives = isAlive(helper)
    if (lives) process.kill(helper, 'SIGKILL')
    expect(lives).toBe(true)
  })

  it('reads the marked line with the spaces or carriage return a config leaves around it', async () => {
    const crlf = shell('crlf', `printf '  __CC_PATH__:/a:/b\\r\\n'`)
    expect(await probeLoginShell('linux', { SHELL: crlf })).toEqual(['/a', '/b'])
  })

  it('text a configuration leaves without a line end does not hide the marked line', async () => {
    const open = shell('leaves-a-line-open', `printf 'hi'\nshift\neval "$1"`)
    expect(await probeLoginShell('linux', { SHELL: open, PATH: '/a:/b' })).toEqual(['/a', '/b'])
  })

  it('Windows runs no probe at all, even with a SHELL that could run', async () => {
    const marker = join(dir, 'probe-ran')
    const records = shell('records', `touch "${marker}"\necho "__CC_PATH__:/somewhere"`)
    expect(await probeLoginShell('win32', { SHELL: records })).toEqual([])
    expect(existsSync(marker)).toBe(false)
    expect(await probeLoginShell('linux', { SHELL: records })).toEqual(['/somewhere'])
    expect(existsSync(marker)).toBe(true)
  })
})

describe('finding a tool on Windows', () => {
  it('reads a quoted PATH entry as the folder inside the quotes', () => {
    const git = 'C:\\Program Files\\Git\\mingw64\\bin\\git.exe'
    expect(whichTool('git', { PATH: 'C:\\Windows;"C:\\Program Files\\Git\\mingw64\\bin"', PATHEXT: '.EXE' }, 'win32', (p) => p === git)).toBe(git)
  })

  const aliases = process.platform === 'win32' && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps') : null
  const alias = (() => {
    try {
      return aliases ? readdirSync(aliases, { withFileTypes: true }).find((e) => e.isSymbolicLink() && /\.exe$/i.test(e.name) && !existsSync(join(aliases, e.name)))?.name : undefined
    } catch {
      return undefined
    }
  })()
  it.skipIf(!alias)('finds a tool that is an App Execution Alias', () => {
    const name = alias!.replace(/\.exe$/i, '')
    expect(whichTool(name, { PATH: aliases!, PATHEXT: '.EXE' }, 'win32')?.toLowerCase()).toBe(join(aliases!, alias!).toLowerCase())
  })

  const npm = 'C:\\Users\\me\\AppData\\Roaming\\npm'
  const files = new Set([`${npm}\\claude`, `${npm}\\claude.cmd`, `${npm}\\claude.ps1`])
  const exists = (p: string) => files.has(p)

  it('returns the .cmd, not the sh script npm writes beside it under the bare name', () => {
    expect(whichTool('claude', { PATH: `C:\\Windows\\System32;${npm}` }, 'win32', exists)).toBe(`${npm}\\claude.cmd`)
  })

  it('tries the PATHEXT extensions in order, folder by folder', () => {
    const local = 'C:\\Users\\me\\.local\\bin'
    const both = new Set([`${local}\\claude.exe`, `${npm}\\claude.cmd`])
    const env = { PATH: `${local};${npm}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
    expect(whichTool('claude', env, 'win32', (p) => both.has(p))).toBe(`${local}\\claude.exe`)
  })

  it('never searches a relative PATH entry, which would resolve against the working directory', () => {
    const planted = new Set(['bin\\git.exe', 'git.exe'])
    expect(whichTool('git', { PATH: 'bin;.' }, 'win32', (p) => planted.has(p))).toBeNull()
  })

  it('reads Path and Pathext whatever their case, as a copy of the Windows environment spells them', () => {
    expect(whichTool('claude', { Path: npm, Pathext: '.EXE;.CMD' }, 'win32', exists)).toBe(`${npm}\\claude.cmd`)
  })

  it('a name that already has an extension is looked up as it is', () => {
    expect(whichTool('claude.cmd', { PATH: npm }, 'win32', exists)).toBe(`${npm}\\claude.cmd`)
  })

  it('falls back to the folders Windows installers write to, not unix ones', () => {
    const dirs = fallbackDirs('win32', { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\me' }, 'C:\\Users\\me')
    expect(dirs).toContain(npm)
    expect(dirs).toContain('C:\\Users\\me\\.local\\bin')
    expect(dirs.some((d) => d.startsWith('/'))).toBe(false)
  })
})

describe('finding a tool under WSL (#2366)', () => {
  const PATH = '/usr/local/bin:/mnt/c/Users/me/AppData/Roaming/npm'
  const there = (path: string) => path === '/mnt/c/Users/me/AppData/Roaming/npm/claude'
  const machine = (files: Record<string, string>) => (path: string) => files[path] ?? null

  it("reads the kernel's release and wsl.conf, and passes over the Windows install there only under WSL", () => {
    const wsl = machine({ '/proc/sys/kernel/osrelease': '5.15.167.4-microsoft-standard-WSL2\n' })
    expect(whichTool('claude', { PATH }, 'linux', there, wsl)).toBeNull()
    const elsewhere = machine({ '/proc/sys/kernel/osrelease': '5.15.167.4-microsoft-standard-WSL2\n', '/etc/wsl.conf': '[automount]\nroot = /windir/\n' })
    expect(whichTool('claude', { PATH }, 'linux', there, elsewhere)).toBe('/mnt/c/Users/me/AppData/Roaming/npm/claude')
    expect(whichTool('claude', { PATH }, 'linux', there, machine({ '/proc/sys/kernel/osrelease': '6.8.0-45-generic\n' }))).toBe('/mnt/c/Users/me/AppData/Roaming/npm/claude')
    expect(whichTool('claude', { PATH }, 'darwin', there, machine({ '/proc/sys/kernel/osrelease': '5.15.167.4-microsoft-standard-WSL2\n' }))).toBe('/mnt/c/Users/me/AppData/Roaming/npm/claude')
  })
})
