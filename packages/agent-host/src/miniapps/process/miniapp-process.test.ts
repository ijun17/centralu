import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { whichTool } from '../../env-path.js'
import { powershell } from '../../os.js'
import { MiniappProcess, MiniappStartError } from './miniapp-process.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { fakeTool } from '../../fake-exe.test-helpers.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'

useWarmProcessTable()

const made: string[] = []
const tempDir = (prefix: string): string => {
  const dir = tempRoot(prefix)
  made.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(made.splice(0).map(removeTree))
})

async function expectStartFailsQuietly(command: string, args: string[], timing: { probeTimeoutMs: number; connectTimeoutMs: number; exitWaitMs: number }): Promise<void> {
  const dir = tempDir('cc-app-epipe-')
  const uncaught: unknown[] = []
  const onUncaught = (e: unknown) => void uncaught.push(e)
  process.on('uncaughtException', onUncaught)
  try {
    const started = MiniappProcess.start({
      command,
      args,
      cwd: dir,
      env: { PATH: process.env.PATH, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) },
      logPath: join(dir, 'app.log'),
      logMaxBytes: 1024 * 1024,
      redact: (t) => t,
      ...timing,
    })
    await expect(started).rejects.toThrow()
    await new Promise((r) => setTimeout(r, 100))
    expect(uncaught.map((e) => (e as NodeJS.ErrnoException).code ?? String(e))).toEqual([])
  } finally {
    process.off('uncaughtException', onUncaught)
  }
}

describe('writing to an app that closed its stdin', () => {
  it.skipIf(process.platform === 'win32')('fails the start, and EPIPE never escapes as an uncaught exception', async () => {
    await expectStartFailsQuietly('/bin/sh', ['-c', 'exec 0<&- 3>&-; sleep 1'], { probeTimeoutMs: 500, connectTimeoutMs: 1500, exitWaitMs: 1500 })
  })

  it.runIf(process.platform === 'win32')('on Windows, fails the start, and EPIPE never escapes as an uncaught exception', async () => {
    const script = [
      '$probe = [Console]::In.ReadLine() | ConvertFrom-Json',
      "$getStd = [Type]::GetType('Microsoft.Win32.Win32Native').GetMethod('GetStdHandle', [Reflection.BindingFlags]'NonPublic,Static')",
      '([Microsoft.Win32.SafeHandles.SafeFileHandle]::new($getStd.Invoke($null, @([int]-10)), $true)).Dispose()',
      "[Console]::Out.WriteLine((@{ jsonrpc = '2.0'; id = $probe.id; error = @{ code = -32601; message = 'Method not found' } } | ConvertTo-Json -Compress))",
      'Start-Sleep -Seconds 1',
    ].join('; ')
    await expectStartFailsQuietly(powershell(), ['-NoProfile', '-NonInteractive', '-Command', script], { probeTimeoutMs: 60_000, connectTimeoutMs: 60_000, exitWaitMs: 5_000 })
  }, 90_000 * SLOW)
})

describe('the stderr lines a failed start carries', () => {
  it('keeps a character split between chunks whole, and drops the carriage return of a CRLF line', async () => {
    const dir = tempDir('cc-app-stderr-')
    const script = [
      "const b = Buffer.from('실패: 한글\\r\\n')",
      'process.stderr.write(b.subarray(0, 4))',
      'setTimeout(() => { process.stderr.write(b.subarray(4)); setTimeout(() => process.exit(3), 50) }, 200)',
    ].join('; ')
    const started = MiniappProcess.start({
      command: process.execPath,
      args: ['-e', script],
      cwd: dir,
      env: process.env,
      logPath: join(dir, 'app.log'),
      logMaxBytes: 1024 * 1024,
      redact: (t) => t,
      probeTimeoutMs: 5000,
      connectTimeoutMs: 5000,
      exitWaitMs: 5000,
    })
    const err = (await started.catch((e: unknown) => e)) as MiniappStartError
    expect(err).toBeInstanceOf(MiniappStartError)
    expect(err.stderr).toEqual(['실패: 한글'])
  })
})

describe("a manifest's command as a path in the app folder", () => {
  const appDir = () => {
    const dir = tempDir('cc-app-cmd-')
    fakeTool(join(dir, 'bin'), 'server', "process.stderr.write('ran from ' + require('node:path').basename(process.cwd()) + '\\n'); process.exit(3)\n")
    return dir
  }
  const start = (dir: string, command: string) =>
    MiniappProcess.start({
      command,
      args: [],
      cwd: dir,
      env: process.env,
      logPath: join(dir, 'logs', 'app.log'),
      logMaxBytes: 1024 * 1024,
      redact: (t) => t,
      probeTimeoutMs: 10_000,
      connectTimeoutMs: 10_000,
      exitWaitMs: 10_000,
    })

  it('starts bin/server from the app folder, its .cmd on Windows', async () => {
    const dir = appDir()
    const err = (await start(dir, 'bin/server').catch((e: unknown) => e)) as MiniappStartError
    expect(err).toBeInstanceOf(MiniappStartError)
    expect(err.head).toBe('exited before it was ready (code 3)')
    expect(err.stderr).toEqual([`ran from ${basename(dir)}`])
  }, 30_000 * SLOW)

  it.runIf(process.platform === 'win32')('on Windows, starts a relative .cmd shim from the app folder', async () => {
    const dir = appDir()
    const err = (await start(dir, '.\\bin\\server.cmd').catch((e: unknown) => e)) as MiniappStartError
    expect(err).toBeInstanceOf(MiniappStartError)
    expect(err.stderr).toEqual([`ran from ${basename(dir)}`])
  }, 30_000 * SLOW)

  it.runIf(process.platform === 'win32')('on Windows, a .cmd that is not a shim fails the start with the reason, and lets go of the log', async () => {
    const dir = appDir()
    writeFileSync(join(dir, 'run.cmd'), '@echo run\r\n')
    const err = (await start(dir, './run.cmd').catch((e: unknown) => e)) as MiniappStartError
    expect(err).toBeInstanceOf(MiniappStartError)
    expect(err.message).toMatch(/EINVAL.*needs a shell/)
    expect(readFileSync(join(dir, 'logs', 'app.log'), 'utf8')).toMatch(/could not run .*run\.cmd/)
    rmSync(join(dir, 'logs'), { recursive: true })
  }, 30_000 * SLOW)
})

describe("a Python app's stderr", () => {
  const found = whichTool(process.platform === 'win32' ? 'python' : 'python3')
  const python = found && !/[\\/]WindowsApps[\\/]/i.test(found) ? found : null
  const start = async (command: string, args: string[], env: NodeJS.ProcessEnv): Promise<MiniappStartError> => {
    const dir = tempDir('cc-app-py-')
    return (await MiniappProcess.start({
      command,
      args,
      cwd: dir,
      env,
      logPath: join(dir, 'app.log'),
      logMaxBytes: 1024 * 1024,
      redact: (t) => t,
      probeTimeoutMs: 10_000,
      connectTimeoutMs: 10_000,
      exitWaitMs: 10_000,
    }).catch((e: unknown) => e)) as MiniappStartError
  }
  const printEnv = "process.stderr.write([process.env.PYTHONIOENCODING, process.env.PYTHONUTF8].join(' ') + String.fromCharCode(10)); process.exit(3)"
  const clean = { ...process.env, PYTHONUTF8: undefined, PYTHONIOENCODING: undefined }

  it("an app's Python writes its standard streams in UTF-8, unless the app's own environment chooses", async () => {
    expect((await start(process.execPath, ['-e', printEnv], clean)).stderr).toEqual(['utf-8 '])
    expect((await start(process.execPath, ['-e', printEnv], { ...clean, PYTHONIOENCODING: 'cp949' })).stderr).toEqual(['cp949 '])
    expect((await start(process.execPath, ['-e', printEnv], { ...clean, PYTHONUTF8: '0' })).stderr).toEqual([' 0'])
  }, 30_000 * SLOW)

  it.runIf(python !== null)("leaves Python's UTF-8 mode and open()'s default encoding as the machine has them", async () => {
    const script = "import locale, sys; print(sys.flags.utf8_mode, locale.getpreferredencoding(False), file=sys.stderr); sys.exit(3)"
    const direct = spawnSync(python!, ['-c', script], { env: clean, encoding: 'utf8', windowsHide: true }).stderr.trim()
    const err = await start(python!, ['-c', script], clean)
    expect(err.stderr).toEqual([direct])
  }, 30_000 * SLOW)

  it.runIf(python !== null)('reaches the log as the app wrote it, Korean included', async () => {
    const err = await start(python!, ['-c', "import sys; print('실패: 한글 설정 오류', file=sys.stderr); sys.exit(3)"], clean)
    expect(err).toBeInstanceOf(MiniappStartError)
    expect(err.stderr).toEqual(['실패: 한글 설정 오류'])
  }, 30_000 * SLOW)
})

describe.skipIf(process.platform === 'win32')('an app’s log file', () => {
  it('is 0600 and holds what the app wrote to stderr', async () => {
    const dir = tempDir('cc-app-logmode-')
    const logPath = join(dir, 'app.log')
    const started = MiniappProcess.start({
      command: process.execPath,
      args: ['-e', "process.stderr.write('boom\\n'); setTimeout(() => process.exit(3), 100)"],
      cwd: dir,
      env: process.env,
      logPath,
      logMaxBytes: 1024 * 1024,
      redact: (t) => t,
      probeTimeoutMs: 5000 * SLOW,
      connectTimeoutMs: 5000 * SLOW,
      exitWaitMs: 5000 * SLOW,
    })
    await started.catch(() => undefined)
    expect(readFileSync(logPath, 'utf8')).toContain('boom')
    expect(statSync(logPath).mode & 0o777).toBe(0o600)
  })
})
