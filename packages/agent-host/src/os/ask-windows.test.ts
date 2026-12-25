import { describe, expect, it, vi } from 'vitest'
import { windowsAround } from './ask-windows.js'
import { memoryOs } from './memory.js'

const CURL = '/mnt/c/Windows/System32/curl.exe'

function wsl() {
  const os = memoryOs({ as: 'posix' })
  os.files.mkdirSync('/proc/sys/kernel', { recursive: true })
  os.files.writeFileSync('/proc/sys/kernel/osrelease', '5.15.167.4-microsoft-standard-WSL2')
  return os
}

const heard = async (stdout: string, code: number) => {
  const os = wsl()
  os.programs.add(CURL, (ctx) => {
    ctx.stdout.write(stdout)
    return code
  })
  return windowsAround(os)!('http://127.0.0.1:17175/word', 1000, 3000)
}

describe('asking a port through Windows, from WSL (#2699)', () => {
  it('is there in WSL only', () => {
    expect(windowsAround(memoryOs({ as: 'posix' }))).toBeNull()
    expect(windowsAround(wsl())).not.toBeNull()
  })

  it('tells an answer, a program that does not answer, and nobody apart', async () => {
    expect(await heard('two\nlines\n0.000312', 0)).toEqual({ said: 'two\nlines' })
    expect(await heard('\n0.000312', 28)).toBe('silent')
    expect(await heard('\n0.000312', 52)).toBe('silent')
    expect(await heard('x'.repeat(5000), 0)).toBe('silent')
    expect(await heard('\n0.000000', 7)).toBe('nobody')
    expect(await heard('\n0.000000', 28)).toBe('nobody')
  })

  it('gives a program of Windows that starts slowly all the time that is left, and no more', async () => {
    const os = wsl()
    os.programs.add(CURL, () => 0)
    const run = vi.spyOn(os.processes, 'run')
    await windowsAround(os)!('http://127.0.0.1:17175/word', 1000, 2700)
    expect(run.mock.calls[0]![1]).toContain('1')
    expect(run.mock.calls[0]![2]).toMatchObject({ timeoutMs: 2700, stopGraceMs: 200 })
  })

  it('cannot ask without a curl.exe, or with programs of Windows switched off', async () => {
    expect(await windowsAround(wsl())!('http://127.0.0.1:17175/word', 1000, 3000)).toBe('cannot ask')
    expect(await heard('', 126)).toBe('cannot ask')
  })
})
