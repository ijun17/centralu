import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const windowsRoot = 'C:\\Windows\\System32\\reg.exe'

describe('which reg.exe reads the ANSI code page', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const systemRoot = process.env.SystemRoot
  const started: string[] = []

  beforeEach(() => {
    started.length = 0
    vi.resetModules()
    vi.doMock('../os/real.js', () => ({
      realOs: () => ({
        processes: {
          runSync: (file: string) => {
            started.push(file)
            return { code: 0, signal: null, stdout: '    ACP    REG_SZ    949\r\n', stderr: '' }
          },
        },
      }),
    }))
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    if (systemRoot === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = systemRoot
    vi.doUnmock('../os/real.js')
    vi.resetModules()
  })

  const needsCodePage = '\\276\\313\\267\\301'

  it.each([
    ['a share', '\\\\planted\\share'],
    ['a rooted path with no drive', '\\Windows'],
  ])('does not start it from SystemRoot as %s', async (_what, root) => {
    process.env.SystemRoot = root
    const { unescapeBytes } = await import('./tunnel.js')
    unescapeBytes(needsCodePage)
    expect(started).toEqual([windowsRoot])
  })
})
