import { describe, expect, it } from 'vitest'
import { commandInterpreter, xdgDataFile, powershell, systemTool } from './os.js'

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
