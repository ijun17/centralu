import { removeWithin } from '../../../tooling/remove-tree.js'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { realOs } from './os/real.js'

const LAUNCHER_CS = String.raw`
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class Launcher {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved, lpDesktop, lpTitle;
    public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, int mask, int flags);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CreateProcessW(string add-on, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, int flags, IntPtr env, string cwd, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, int len);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll", SetLastError = true)] static extern int ResumeThread(IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern int WaitForSingleObject(IntPtr h, int ms);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr h, out int code);

  // CommandLineToArgvW's rules, the ones node follows when it reads its own command line
  static string Quote(string a) {
    if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return a;
    var sb = new StringBuilder("\"");
    for (int i = 0; i < a.Length; i++) {
      int slashes = 0;
      while (i < a.Length && a[i] == '\\') { slashes++; i++; }
      if (i == a.Length) { sb.Append('\\', slashes * 2); break; }
      if (a[i] == '"') { sb.Append('\\', slashes * 2 + 1); sb.Append('"'); }
      else { sb.Append('\\', slashes); sb.Append(a[i]); }
    }
    return sb.Append('"').ToString();
  }

  static int Main(string[] args) {
    // <this exe>.target: the node binary on line 1, the script on line 2. Without one, this exe is a
    // node.exe in an archive (fakeNodeExe): the node binary is CC_FAKE_NODE, and there is no script
    var self = System.Reflection.Assembly.GetExecutingAssembly().Location;
    string node, script = null;
    if (File.Exists(self + ".target")) {
      var target = File.ReadAllLines(self + ".target");
      node = target[0];
      if (target.Length > 1 && target[1].Length > 0) script = target[1];
    } else node = Environment.GetEnvironmentVariable("CC_FAKE_NODE");
    if (node == null) { Console.Error.WriteLine("fake exe: no .target file and no CC_FAKE_NODE"); return 127; }
    var cmd = new StringBuilder(Quote(node));
    if (script != null) cmd.Append(' ').Append(Quote(script));
    foreach (var a in args) cmd.Append(' ').Append(Quote(a));

    var si = new STARTUPINFO();
    si.cb = Marshal.SizeOf(si);
    si.dwFlags = 0x100; // STARTF_USESTDHANDLES
    si.hStdInput = GetStdHandle(-10); si.hStdOutput = GetStdHandle(-11); si.hStdError = GetStdHandle(-12);
    foreach (var h in new[] { si.hStdInput, si.hStdOutput, si.hStdError }) if (h != IntPtr.Zero && h != new IntPtr(-1)) SetHandleInformation(h, 1, 1);

    // The job ends the script with this launcher, however the launcher ends
    var job = CreateJobObject(IntPtr.Zero, null);
    var info = Marshal.AllocHGlobal(144); // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on x64
    for (int i = 0; i < 144; i++) Marshal.WriteByte(info, i, 0);
    Marshal.WriteInt32(info, 16, 0x2000); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    SetInformationJobObject(job, 9, info, 144);

    PROCESS_INFORMATION pi;
    // CREATE_SUSPENDED | CREATE_NO_WINDOW
    if (!CreateProcessW(null, cmd, IntPtr.Zero, IntPtr.Zero, true, 0x4 | 0x08000000, IntPtr.Zero, null, ref si, out pi)) {
      Console.Error.WriteLine("fake exe: cannot start " + cmd + " (error " + Marshal.GetLastWin32Error() + ")");
      return 127;
    }
    AssignProcessToJobObject(job, pi.hProcess);
    ResumeThread(pi.hThread);
    WaitForSingleObject(pi.hProcess, -1);
    int code; GetExitCodeProcess(pi.hProcess, out code);
    return code;
  }
}
`

let launcherCache: string | undefined

function launcher(): string {
  if (launcherCache) return launcherCache
  const windir = process.env.SystemRoot || 'C:\\Windows'
  const csc = join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const folder = join(process.env.CC_TEST_RUN_TMP ?? tmpdir(), `cc-fake-exe-${createHash('sha256').update(LAUNCHER_CS).digest('hex').slice(0, 12)}`)
  const exe = join(folder, 'launcher.exe')
  if (!existsSync(exe)) {
    mkdirSync(folder, { recursive: true })
    const unique = `${process.pid}-${Date.now()}`
    const src = join(folder, `launcher-${unique}.cs`)
    const tmp = join(folder, `launcher-${unique}.exe`)
    writeFileSync(src, LAUNCHER_CS)
    execFileSync(csc, ['/nologo', '/target:exe', '/platform:x64', `/out:${tmp}`, src], { stdio: 'pipe', timeout: 120_000 })
    try {
      renameSync(tmp, exe)
    } catch {
      rmSync(tmp, { force: true })
    }
    rmSync(src, { force: true })
  }
  return (launcherCache = exe)
}

export function buildLauncherEarly(): void {
  if (process.platform !== 'win32') return
  try {
    launcher()
  } catch {}
}

export function fakeNodeExe(): Buffer {
  return readFileSync(launcher())
}

export function fakeExe(dir: string, name: string, source: string): string {
  mkdirSync(dir, { recursive: true })
  if (process.platform !== 'win32') {
    const file = join(dir, name)
    writeFileSync(file, source.startsWith('#!') ? source : `#!/usr/bin/env node\n${source}`)
    chmodSync(file, 0o755)
    return file
  }
  const exe = join(dir, `${name}.exe`)
  const script = join(dir, `${name}.fake.cjs`)
  writeFileSync(script, source)
  copyFileSync(launcher(), exe)
  writeFileSync(`${exe}.target`, `${process.execPath}\n${script}\n`)
  return exe
}

export function fakeTool(dir: string, name: string, source: string): string {
  const script = join(dir, 'node_modules', `${name}.cjs`)
  mkdirSync(dirname(script), { recursive: true })
  writeFileSync(script, source)
  writeFileSync(join(dir, `${name}.cmd`), `@"${process.execPath}" "%~dp0\\node_modules\\${name}.cjs" %*\r\n`)
  writeFileSync(join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(join(dir, name), 0o755)
  return dir
}

export function insideOf(base: string, dir: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync.native(p)
    } catch {
      return resolve(p)
    }
  }
  const { paths } = realOs()
  return paths.inside(real(base), real(dir)) && !paths.same(real(base), real(dir))
}

export async function removeFakeDir(dir: string, os: { platform: NodeJS.Platform; tmp: string } = { platform: process.platform, tmp: tmpdir() }): Promise<void> {
  try {
    await removeWithin(dir, 3000)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? ''
    if (os.platform !== 'win32' || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(code) || !insideOf(os.tmp, dir)) throw e
    console.warn(`[test cleanup] ${dir} is still in use (${code}); left to the system's temporary folder cleanup`)
  }
}

export function linkNode(dir: string): void {
  mkdirSync(dir, { recursive: true })
  if (process.platform !== 'win32') return symlinkSync(process.execPath, join(dir, 'node'))
  const exe = join(dir, 'node.exe')
  try {
    linkSync(process.execPath, exe)
  } catch {
    copyFileSync(process.execPath, exe)
  }
}

export function windowsSystemEnv(): Record<string, string> {
  if (process.platform !== 'win32') return {}
  const out: Record<string, string> = {}
  for (const k of ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramData']) {
    const v = process.env[k]
    if (v !== undefined) out[k] = v
  }
  return out
}

export function gitWrapper(dir: string): string[] {
  if (process.platform !== 'win32') {
    const gitBin = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git')
    writeFileSync(join(dir, 'git'), `#!/bin/sh\nexec "${gitBin}" "$@"\n`)
    chmodSync(join(dir, 'git'), 0o755)
    return []
  }
  return [dirname(execFileSync('where.exe', ['git.exe'], { encoding: 'utf8' }).split(/\r?\n/)[0]!.trim())]
}
