import { endsWorkWithJob, powershell } from '../os.js'
import { execText } from '../os/exec.js'

export const WORK_JOB_LIMITS = 0x2000

const JOIN_SCRIPT = (pid: number, limits: number) => `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class CentraluWorkJob {
  [StructLayout(LayoutKind.Sequential)] struct Basic { public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong R, W, O, RB, WB, OB; }
  [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic BasicLimitInformation; public Io IoInfo; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed; }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref Extended info, int length);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(int access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DuplicateHandle(IntPtr fromProcess, IntPtr handle, IntPtr toProcess, out IntPtr copy, int access, bool inherit, int options);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, long[] info, int length, IntPtr returned);
  static int ParentOf(int pid) {
    long[] info = new long[6];
    IntPtr process = OpenProcess(0x1000, false, pid);
    NtQueryInformationProcess(process, 0, info, 48, IntPtr.Zero);
    CloseHandle(process);
    return (int)info[5];
  }
  static string HoldParentsParent(int pid, IntPtr host) {
    IntPtr held = OpenProcess(0x1000, false, ParentOf(ParentOf(pid)));
    if (held == IntPtr.Zero) return "open " + Marshal.GetLastWin32Error();
    return DuplicateHandle(GetCurrentProcess(), held, host, out held, 0, false, 3) ? "holds" : "handle " + Marshal.GetLastWin32Error();
  }
  public static string Join(int pid, uint limits) {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    if (job == IntPtr.Zero) return "create " + Marshal.GetLastWin32Error();
    try {
      Extended info = new Extended();
      info.BasicLimitInformation.LimitFlags = limits;
      if (!SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(Extended)))) return "limits " + Marshal.GetLastWin32Error();
      // PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_DUP_HANDLE
      IntPtr host = OpenProcess(0x0100 | 0x0001 | 0x0040, false, pid);
      if (host == IntPtr.Zero) return "open " + Marshal.GetLastWin32Error();
      try {
        IntPtr copy;
        // DUPLICATE_SAME_ACCESS, not inheritable
        if (!DuplicateHandle(GetCurrentProcess(), job, host, out copy, 0, false, 2)) return "handle " + Marshal.GetLastWin32Error();
        if (!AssignProcessToJobObject(job, host)) return "assign " + Marshal.GetLastWin32Error();
        return "ok " + copy.ToInt64() + " " + HoldParentsParent(pid, host);
      } finally { CloseHandle(host); }
    } finally { CloseHandle(job); }
  }
}
'@
[CentraluWorkJob]::Join(${pid}, ${limits})
`

export type WorkJob = { state: 'joined'; handle: number; notHeld?: string } | { state: 'not needed' } | { state: 'failed'; reason: string }

export type WorkJobOs = {
  needed: boolean
  powershell: (script: string) => Promise<string>
}

const REAL_OS: WorkJobOs = {
  needed: endsWorkWithJob(),
  powershell: async (script) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const { stdout } = await execText(powershell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeoutMs: 30_000 })
    return stdout
  },
}

export async function joinWorkJob(pid: number = process.pid, os: WorkJobOs = REAL_OS): Promise<WorkJob> {
  if (!workJobWanted(os)) return { state: 'not needed' }
  try {
    const said = (await os.powershell(JOIN_SCRIPT(pid, WORK_JOB_LIMITS))).trim()
    const joined = /^ok (\d+) (?:holds|(.+))$/.exec(said)
    return joined ? { state: 'joined', handle: Number(joined[1]), ...(joined[2] ? { notHeld: joined[2] } : {}) } : { state: 'failed', reason: said || 'no answer' }
  } catch (e) {
    const err = e as { stderr?: string; message?: string }
    return { state: 'failed', reason: (err.stderr?.trim() || err.message || String(e)).split('\n')[0]!.slice(0, 300) }
  }
}

export function workJobWanted(os: Pick<WorkJobOs, 'needed'> = REAL_OS): boolean {
  return os.needed
}

export function workJobLine(job: WorkJob): string | null {
  if (job.state === 'joined') return `[agent-host] work processes end with this host (a Windows job object); terminals are outside it${job.notHeld ? `. The process two above this host could not be held (${job.notHeld}): a program that ends a tree by parent ids alone may take this host for its own` : ''}`
  if (job.state === 'failed') return `[agent-host] could not tie work processes to this host (a Windows job object): ${job.reason}. What they start may outlive it`
  return null
}
