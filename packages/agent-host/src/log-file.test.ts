import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MAX_LOG_BYTES, RollingFile, hostLogPath, lineStamps, rotateIfLarge, startupBanner, teeStderrToFile } from './log-file.js'

const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'cc-log-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('the host log file', () => {
  it('text written to stderr also remains in the file', () => {
    const path = hostLogPath(tmp())
    const stop = teeStderrToFile(path)
    try {
      process.stderr.write('[agent-host] hello\n')
    } finally {
      stop()
    }
    expect(readFileSync(path, 'utf8')).toContain('[agent-host] hello')
  })

  it('puts the time in front of each line in the file (#1784, #2377)', () => {
    const path = hostLogPath(tmp())
    const stop = teeStderrToFile(path)
    try {
      process.stderr.write('[mail] one\n[sleep] two\n')
    } finally {
      stop()
    }
    expect(readFileSync(path, 'utf8')).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z \[mail\] one\n\d{4}-\d\d-\d\dT[\d:.]+Z \[sleep\] two\n$/)
  })

  it('stamps a line once though it comes in parts, and leaves a blank line blank', () => {
    const stamp = lineStamps(() => new Date(0))
    const at = new Date(0).toISOString()
    expect([stamp('[a] st'), stamp('arts\n\n[b] '), stamp('ends\n'), stamp(''), stamp('[c]\n')].join('')).toBe(`${at} [a] starts\n\n${at} [b] ends\n${at} [c]\n`)
  })

  it('the original stderr still flows through as well (not intercepted)', () => {
    const path = hostLogPath(tmp())
    const seen: string[] = []
    const real = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((c: unknown) => {
      seen.push(String(c))
      return true
    }) as typeof process.stderr.write
    const stop = teeStderrToFile(path)
    try {
      process.stderr.write('is this visible\n')
    } finally {
      stop()
      process.stderr.write = real
    }
    expect(seen.join('')).toContain('is this visible')
    expect(readFileSync(path, 'utf8')).toContain('is this visible')
  })

  it.each([
    { what: 'the file is open', gone: false, seen: ['', ''] },
    ...(process.platform === 'win32' ? [] : [{ what: 'the file could not be opened again', gone: true, seen: ['', 'two\n'] }]),
  ])('under a keeper, stderr gets a line only when the file does not: $what (#3513)', async ({ gone, seen }) => {
    const dir = tmp()
    const path = hostLogPath(dir)
    const passed: string[] = []
    const real = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((c: unknown, cb: () => void) => {
      passed.push(String(c))
      cb()
      return true
    }) as typeof process.stderr.write
    const stop = teeStderrToFile(path, gone ? 40 : undefined, false)
    try {
      if (gone) rmSync(dir, { recursive: true })
      await new Promise<void>((written) => process.stderr.write('one\n', () => written()))
      await new Promise<void>((written) => process.stderr.write('two\n', () => written()))
    } finally {
      stop()
      process.stderr.write = real
    }
    expect(passed).toEqual(seen)
    if (!gone) expect(readFileSync(path, 'utf8')).toMatch(/ one\n.* two\n$/)
  })

  it('rolls over and keeps only one prior generation once it overflows (does not silently eat up the folder)', () => {
    const path = hostLogPath(tmp())
    writeFileSync(path, 'x'.repeat(100))
    expect(rotateIfLarge(path, 50)).toBe(true)
    expect(existsSync(`${path}.1`)).toBe(true)
    expect(existsSync(path)).toBe(false)
  })

  it('leaves it alone while it is still small', () => {
    const path = hostLogPath(tmp())
    writeFileSync(path, 'x'.repeat(10))
    expect(rotateIfLarge(path, MAX_LOG_BYTES)).toBe(false)
    expect(existsSync(`${path}.1`)).toBe(false)
  })

  it('rolls over even if it overflows mid-write, and keeps writing', () => {
    const path = hostLogPath(tmp())
    const stop = teeStderrToFile(path, 64)
    try {
      for (let i = 0; i < 12; i++) process.stderr.write(`line ${i} ${'y'.repeat(20)}\n`)
      process.stderr.write('after-roll\n')
    } finally {
      stop()
    }
    expect(existsSync(`${path}.1`)).toBe(true)
    expect(readFileSync(path, 'utf8')).toContain('after-roll')
  })

  it('does not hold onto a dead fd when the rollover fails, and keeps writing to the same file', () => {
    const dir = tmp()
    const path = hostLogPath(dir)
    mkdirSync(`${path}.1`)
    writeFileSync(join(`${path}.1`, 'in-the-way'), '')
    const stop = teeStderrToFile(path, 64)
    try {
      for (let i = 0; i < 12; i++) process.stderr.write(`line ${i} ${'y'.repeat(20)}\n`)
      process.stderr.write('after-failed-roll\n')
    } finally {
      stop()
    }
    expect(statSync(`${path}.1`).isDirectory()).toBe(true)
    expect(readFileSync(path, 'utf8')).toContain('line 0')
    expect(readFileSync(path, 'utf8')).toContain('after-failed-roll')
  })

  it('the startup banner states the build, DB, and pid on its own', () => {
    const b = startupBanner({ build: 'abc1234', db: '/x/store.db', pid: 42 })
    expect(b).toContain('abc1234')
    expect(b).toContain('/x/store.db')
    expect(b).toContain('42')
  })
})

describe.skipIf(process.platform === 'win32')('a new log file’s mode', () => {
  it('is 0600 for the host log, after a rollover too', () => {
    const path = hostLogPath(tmp())
    const stop = teeStderrToFile(path, 64)
    try {
      process.stderr.write(`${'x'.repeat(100)}\n`)
      process.stderr.write('after the rollover\n')
    } finally {
      stop()
    }
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(`${path}.1`).mode & 0o777).toBe(0o600)
  })
})

describe('RollingFile', () => {
  it.skipIf(process.platform === 'win32')('is 0600, and 0600 again after a rollover', () => {
    const path = join(tmp(), 'app.log')
    const file = new RollingFile(path, 64)
    file.write(`${'x'.repeat(100)}\n`)
    file.write('after the rollover\n')
    file.close()
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(`${path}.1`).mode & 0o777).toBe(0o600)
    expect(readFileSync(path, 'utf8')).toBe('after the rollover\n')
  })

  it.skipIf(process.platform === 'win32')('narrows a log an older build created 0644', () => {
    const path = join(tmp(), 'app.log')
    writeFileSync(path, 'old line\n', { mode: 0o644 })
    chmodSync(path, 0o644)
    const file = new RollingFile(path)
    file.write('new line\n')
    file.close()
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(readFileSync(path, 'utf8')).toBe('old line\nnew line\n')
  })

  it('writes nothing once closed, even past the rollover size (it must not open the file again)', () => {
    const path = join(tmp(), 'app.log')
    const file = new RollingFile(path, 64)
    file.write('first\n')
    file.close()
    file.write(`${'x'.repeat(100)}\n`)
    expect(readFileSync(path, 'utf8')).toBe('first\n')
    expect(existsSync(`${path}.1`)).toBe(false)
  })

  it('goes quiet instead of throwing when the file cannot be opened', () => {
    const file = new RollingFile(join(tmp(), 'no-such-folder', 'app.log'))
    expect(file.isOpen).toBe(false)
    expect(() => file.write('x\n')).not.toThrow()
  })
})

describe('stdout does not leak into the file', () => {
  it('teeStderrToFile does not touch stdout — the token goes out that way', () => {
    const path = hostLogPath(tmp())
    const before = process.stdout.write
    const stop = teeStderrToFile(path)
    try {
      expect(process.stdout.write).toBe(before)
      process.stdout.write('{"ready":true,"token":"secret-token"}\n')
    } finally {
      stop()
    }
    expect(existsSync(path) ? readFileSync(path, 'utf8') : '').not.toContain('secret-token')
  })
})
