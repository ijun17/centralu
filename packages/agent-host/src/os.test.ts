import { describe, expect, it } from 'vitest'
import { commandInterpreter, cursorSignInStore, openCodeMatchesAnyCase, xdgDataFile, powershell, systemSettingsFolder, systemTool } from './os.js'

/**
 * Windows looks a relative program path up in the working directory first, and the host works in a project's folder:
 * a system program has to be named by a whole path. An empty `SystemRoot` made taskkill's `System32\taskkill.exe`
 * relative (#428).
 */
describe('a Windows system program', () => {
  it('is under %SystemRoot%\\System32 when SystemRoot is a whole path from a drive', () => {
    expect(systemTool(['taskkill.exe'], { SystemRoot: 'D:\\Win' })).toBe('D:\\Win\\System32\\taskkill.exe')
    expect(powershell({ SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(powershell({ SystemRoot: '' })).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  })

  it.each([undefined, '', 'Windows', '.\\Windows', 'C:Windows', '\\Windows'])('never under a SystemRoot of %j, which is not one', (root) => {
    expect(systemTool(['taskkill.exe'], { SystemRoot: root })).toBe('C:\\Windows\\System32\\taskkill.exe')
  })

  it('cmd is %ComSpec% only when that is a whole path, else the one under System32', () => {
    expect(commandInterpreter({ ComSpec: 'C:\\Windows\\system32\\cmd.exe' })).toBe('C:\\Windows\\system32\\cmd.exe')
    expect(commandInterpreter({ ComSpec: 'cmd.exe', SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\System32\\cmd.exe')
    expect(commandInterpreter({ ComSpec: '' })).toBe('C:\\Windows\\System32\\cmd.exe')
  })
})

describe('systemSettingsFolder', () => {
  it("is each OS's folder for every user's settings", () => {
    expect(systemSettingsFolder('opencode', { ProgramData: 'D:\\Data' }, 'win32')).toBe('D:\\Data\\opencode')
    expect(systemSettingsFolder('opencode', {}, 'win32')).toBe('C:\\ProgramData\\opencode')
    expect(systemSettingsFolder('opencode', {}, 'darwin')).toBe('/Library/Application Support/opencode')
    expect(systemSettingsFolder('opencode', {}, 'linux')).toBe('/etc/opencode')
  })
})

describe('cursorSignInStore (#2459)', () => {
  it("is the CLI's file under %APPDATA% on Windows, the domain title-cased, with no Keychain", () => {
    expect(cursorSignInStore('cursor', { APPDATA: 'D:\\Roaming' }, 'C:\\Users\\p', 'win32')).toEqual({ keychain: null, file: 'D:\\Roaming\\Cursor\\auth.json' })
    expect(cursorSignInStore('cursor', {}, 'C:\\Users\\p', 'win32').file).toBe('C:\\Users\\p\\AppData\\Roaming\\Cursor\\auth.json')
  })

  it('is the login Keychain item on macOS, then the file in the home folder', () => {
    expect(cursorSignInStore('cursor', { XDG_CONFIG_HOME: '/x' }, '/Users/p', 'darwin')).toEqual({
      keychain: { program: '/usr/bin/security', service: 'cursor-access-token', account: 'cursor-user' },
      file: '/Users/p/.cursor/auth.json',
    })
  })

  it("is the file in XDG's config folder elsewhere, with no Keychain", () => {
    expect(cursorSignInStore('cursor', { XDG_CONFIG_HOME: '/x' }, '/home/p', 'linux')).toEqual({ keychain: null, file: '/x/cursor/auth.json' })
    expect(cursorSignInStore('cursor', {}, '/home/p', 'linux').file).toBe('/home/p/.config/cursor/auth.json')
  })
})

describe('xdgDataFile (#2462)', () => {
  const FILE = ['app', 'auth.json']

  it("is in XDG's data folder when it is set, on every OS", () => {
    expect(xdgDataFile(FILE, { XDG_DATA_HOME: '/x' }, '/home/p', 'linux')).toBe('/x/app/auth.json')
    expect(xdgDataFile(FILE, { XDG_DATA_HOME: '/x' }, '/Users/p', 'darwin')).toBe('/x/app/auth.json')
    expect(xdgDataFile(FILE, { XDG_DATA_HOME: 'D:\\data', APPDATA: 'D:\\Roaming' }, 'C:\\Users\\p', 'win32')).toBe('D:\\data\\app\\auth.json')
  })

  it('is under ~/.local/share otherwise, on Windows too', () => {
    expect(xdgDataFile(FILE, {}, '/home/p', 'linux')).toBe('/home/p/.local/share/app/auth.json')
    expect(xdgDataFile(FILE, {}, '/Users/p', 'darwin')).toBe('/Users/p/.local/share/app/auth.json')
    expect(xdgDataFile(FILE, { APPDATA: 'D:\\Roaming', XDG_DATA_HOME: '' }, 'C:\\Users\\p', 'win32')).toBe('C:\\Users\\p\\.local\\share\\app\\auth.json')
  })
})

describe('openCodeMatchesAnyCase', () => {
  it('is Windows only, as OpenCode 1.19.4 builds its match', () => {
    expect(openCodeMatchesAnyCase('win32')).toBe(true)
    expect(openCodeMatchesAnyCase('darwin')).toBe(false)
    expect(openCodeMatchesAnyCase('linux')).toBe(false)
  })
})
