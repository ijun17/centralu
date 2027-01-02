import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { endsWorkWithJob, powershell, systemTool } from '../os.js'
import { execText } from '../os/exec.js'
import { settle } from '../dev-services/process-tree.test-helpers.js'
import { fileHolding, ownProcesses } from '../process.test-helpers.js'
import { WORK_JOB_LIMITS, joinWorkJob, workJobLine, workJobWanted } from './work-job.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'

describe('joining the work job', () => {
  const os = (answer: (script: string) => Promise<string>, needed = true) => ({ needed, powershell: answer })
  afterEach(() => vi.unstubAllEnvs())

  it('is not asked for where process groups end a tree', async () => {
    let asked = false
    const job = await joinWorkJob(1234, os(async () => ((asked = true), 'ok 1'), false))
    expect(job).toEqual({ state: 'not needed' })
    expect(asked).toBe(false)
    expect(workJobLine(job)).toBeNull()
  })

  it('is joined under a keeper too: the keeper holds none of the host children, so nothing needs to outlive the host', async () => {
    vi.stubEnv('CC_KEEPER', '1')
    let asked = false
    const job = await joinWorkJob(1234, os(async () => ((asked = true), 'ok 9 holds')))
    expect(job).toEqual({ state: 'joined', handle: 9 })
    expect(asked).toBe(true)
    expect(workJobWanted({ needed: true })).toBe(true)
    expect(workJobWanted({ needed: false })).toBe(false)
  })

  it('asks for a job that ends its processes when closed, with no breakaway, for the pid given', async () => {
    let script = ''
    const job = await joinWorkJob(4321, os(async (s) => ((script = s), 'ok 720 holds\r\n')))
    expect(job).toEqual({ state: 'joined', handle: 720 })
    expect(WORK_JOB_LIMITS).toBe(0x2000)
    expect(script).toContain(`Join(4321, ${WORK_JOB_LIMITS})`)
    expect(script).toMatch(/DuplicateHandle\(GetCurrentProcess\(\), job, host, out copy, 0, false, 2\)/)
    expect(workJobLine(job)).toContain('end with this host')
    expect(workJobLine(job)).not.toContain('could not be held')
    const alone = await joinWorkJob(4321, os(async () => 'ok 720 open 5\r\n'))
    expect(alone).toEqual({ state: 'joined', handle: 720, notHeld: 'open 5' })
    expect(workJobLine(alone)).toContain('end with this host')
    expect(workJobLine(alone)).toContain('could not be held (open 5)')
  })

  it('says why when Windows refused, or PowerShell could not run, and never throws', async () => {
    expect(await joinWorkJob(1, os(async () => 'assign 5'))).toEqual({ state: 'failed', reason: 'assign 5' })
    const refused = await joinWorkJob(1, os(async () => Promise.reject(Object.assign(new Error('Command failed'), { stderr: 'Add-Type : Cannot add type.\r\nmore' }))))
    expect(refused).toEqual({ state: 'failed', reason: 'Add-Type : Cannot add type.\r' })
    expect(workJobLine(refused)).toContain('may outlive it')
  })
})

const READ_JOB = (pid: number, handle: number) => `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class ReadJob {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long A; public long B; public uint LimitFlags; public UIntPtr C; public UIntPtr D; public uint E; public UIntPtr F; public uint G; public uint H; }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong R, W, O, RB, WB, OB; }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic BasicLimitInformation; public Io IoInfo; public UIntPtr A; public UIntPtr B; public UIntPtr C; public UIntPtr D; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DuplicateHandle(IntPtr fromProcess, IntPtr handle, IntPtr toProcess, out IntPtr copy, int access, bool inherit, int options);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int infoClass, out Extended info, int length, IntPtr returned);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
  public static string Read(int pid, long handle) {
    IntPtr owner = OpenProcess(0x0040 | 0x1000, false, pid);
    IntPtr job;
    if (!DuplicateHandle(owner, new IntPtr(handle), GetCurrentProcess(), out job, 0, false, 2)) return "copy " + Marshal.GetLastWin32Error();
    Extended info;
    if (!QueryInformationJobObject(job, 9, out info, Marshal.SizeOf(typeof(Extended)), IntPtr.Zero)) return "query " + Marshal.GetLastWin32Error();
    bool inIt;
    IsProcessInJob(owner, job, out inIt);
    return info.BasicLimitInformation.LimitFlags + " " + inIt;
  }
}
'@
[ReadJob]::Read(${pid}, ${handle})
`

const KEEPS_ITS_NUMBER = (pid: number) => `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Ended {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  public static bool Kept(int pid) { return OpenProcess(0x1000, false, pid) != IntPtr.Zero; }
}
'@
[Ended]::Kept(${pid})
`

describe.runIf(endsWorkWithJob())('the work job on Windows (#1067)', () => {
  const HELPER = fileURLToPath(new URL('./work-job.test-helpers.ts', import.meta.url))
  const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
  const WORK = ['grouped', 'gitsh', 'command']
  let dir = ''
  let host: ChildProcess | undefined
  const started: number[] = []
  let own = ownProcesses()
  const alive = (pid: number) => own.alive(pid)
  afterEach(async () => {
    own.end(started.splice(0))
    host?.kill()
  })

  async function standIn(): Promise<{ pid: (name: string) => number; job: { state: string; handle?: number; broker?: number } }> {
    own = ownProcesses()
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-work-job-')))
    host = spawn(process.execPath, ['--import', 'tsx', HELPER, dir, 'join'], { cwd: ROOT, stdio: 'ignore', windowsHide: true })
    const pid = (name: string) => (existsSync(join(dir, `${name}.pid`)) ? Number(readFileSync(join(dir, `${name}.pid`), 'utf8')) : 0)
    const names = [...WORK, 'terminal', 'update']
    const up = await settle(() => names.filter((n) => pid(n) > 0), (got) => got.length === names.length, 30_000 * SLOW)
    started.push(...up.map(pid))
    expect(up.sort()).toEqual([...names].sort())
    return { pid, job: await fileHolding(join(dir, 'job.json'), (t) => JSON.parse(t) as { state: string; handle?: number; broker?: number }) }
  }

  it('the job the host holds ends its processes when closed, allows no breakaway, and has the host in it', { timeout: 60_000 * SLOW }, async () => {
    const { job } = await standIn()
    expect(job.state).toBe('joined')
    const read = execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', READ_JOB(host!.pid!, job.handle!)], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim()
    const [flags, inIt] = read.split(' ')
    expect(inIt, read).toBe('True')
    expect(Number(flags) & 0x2000, read).toBe(0x2000)
    expect(Number(flags) & (0x800 | 0x1000), read).toBe(0)
  })

  it('the number of the process that started the launcher is not given out again while the host runs', { timeout: 60_000 * SLOW }, async () => {
    own = ownProcesses()
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-work-job-')))
    const chain = join(dir, 'chain.cjs')
    writeFileSync(
      chain,
      `const below = Number(process.argv[2])
if (below) require('node:child_process').spawn(process.execPath, [__filename, String(below - 1)], { detached: true, stdio: 'inherit', windowsHide: true })
else require('node:fs').writeFileSync(require('node:path').join(__dirname, 'host.json'), JSON.stringify([process.pid, process.ppid]))
setTimeout(() => {}, 120_000)\n`,
    )
    const starter = spawn(process.execPath, [chain, '2'], { stdio: 'ignore', windowsHide: true })
    started.push(starter.pid!)
    const ended = new Promise((resolve) => starter.once('close', resolve))
    const [standIn, launcher] = await fileHolding(join(dir, 'host.json'), (t) => JSON.parse(t) as [number, number], 30_000 * SLOW)
    started.push(standIn, launcher)
    const kept = async () => (await execText(powershell(), ['-NoProfile', '-NonInteractive', '-Command', KEEPS_ITS_NUMBER(starter.pid!)], { timeoutMs: 30_000 * SLOW })).stdout.trim()

    expect(await joinWorkJob(standIn)).toEqual({ state: 'joined', handle: expect.any(Number) })
    starter.kill()
    await ended
    expect(alive(starter.pid!)).toBe(false)
    expect(await kept()).toBe('True')

    process.kill(standIn)
    expect(await settle(() => alive(standIn), (up) => !up, 10_000 * SLOW)).toBe(false)
    await eventually(async () => (await kept()) === 'False')
  })

  it('a host killed takes its work with it, and leaves what a terminal started and a CLI update', { timeout: 60_000 * SLOW }, async () => {
    const { pid, job } = await standIn()
    expect(job.state).toBe('joined')
    const work = WORK.map(pid)
    expect([...work, pid('terminal'), pid('update')].every(alive)).toBe(true)

    execFileSync(systemTool(['taskkill.exe']), ['/PID', String(host!.pid), '/F'], { stdio: 'ignore', windowsHide: true })
    expect(await settle(() => work.filter(alive), (left) => left.length === 0, 10_000 * SLOW)).toEqual([])
    expect(await settle(() => alive(job.broker!), (up) => !up, 10_000 * SLOW)).toBe(false)
    expect(alive(pid('terminal'))).toBe(true)
    expect(alive(pid('update'))).toBe(true)
  })
})
