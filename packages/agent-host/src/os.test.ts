import { describe, expect, it } from 'vitest'
import { commandInterpreter, powershell, systemTool } from './os.js'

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
