import { spawn } from 'node:child_process'
import { Socket } from 'node:net'
import type { Readable, Writable } from 'node:stream'
import { powershell } from '../os.js'

const READ_TABLE = [
  "$tb = [AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'CcProc'), 'Run').DefineDynamicModule('CcProc').DefineType('CcNt', 'Public,Class')",
  "$tb.DefinePInvokeMethod('NtQuerySystemInformation', 'ntdll.dll', 'Public,Static,PinvokeImpl', 'Standard', [int], [Type[]]@([int], [IntPtr], [int], [int].MakeByRefType()), 'Winapi', 'Unicode').SetImplementationFlags('PreserveSig')",
  '$nt = $tb.CreateType()',
  '$M = [Runtime.InteropServices.Marshal]',
  'function Read-Table {',
  '  $size = 1MB',
  '  while ($true) {',
  '    $buf = $M::AllocHGlobal($size)',
  '    $need = 0',
  '    $st = $nt::NtQuerySystemInformation(5, $buf, $size, [ref]$need)',
  '    if ($st -eq 0) { break }',
  '    $M::FreeHGlobal($buf)',
  '    if ($st -ne -1073741820) { throw "NtQuerySystemInformation status $st" }',
  '    $size = $need + 64KB',
  '  }',
  '  try {',
  '    $sb = New-Object Text.StringBuilder',
  '    $off = 0',
  '    do {',
  '      $p = [IntPtr]::Add($buf, $off)',
  '      $next = $M::ReadInt32($p, 0)',
  '      $ct = $M::ReadInt64($p, 0x20)',
  '      if ($ct -ne 0) {',
  "        [void]$sb.Append($M::ReadIntPtr($p, 0x50).ToInt64()).Append(' ').Append($M::ReadIntPtr($p, 0x58).ToInt64()).Append(' ').Append([long][Math]::Floor(($ct - 116444736000000000) / 10000)).Append(\"`n\")",
  '      }',
  '      $off += $next',
  '    } while ($next -ne 0)',
  '    $sb.ToString()',
  '  } finally { $M::FreeHGlobal($buf) }',
  '}',
].join('\n')

export const READ_ONCE = `${READ_TABLE}\nRead-Table`

const SERVE = [
  READ_TABLE,
  '$o = [Console]::Out',
  'while ($null -ne ($line = [Console]::In.ReadLine())) {',
  '  try { $o.Write((Read-Table)) } catch { $o.Write("ERR $($_.Exception.Message)`n") }',
  '  $o.Write("END`n"); $o.Flush()',
  '}',
].join('\n')

export const POWERSHELL_ARGS = ['-NoProfile', '-NonInteractive', '-Command'] as const

export type TableReader = {
  read(timeoutMs: number): Promise<string>
  warm(): void
  stop(): void
}

export type ReaderProcess = {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  kill(): boolean
  unref(): void
  on(event: 'exit', listener: (code: number | null) => void): unknown
  on(event: 'error', listener: (e: Error) => void): unknown
}

const startServer = (): ReaderProcess => spawn(powershell(), [...POWERSHELL_ARGS, SERVE], { windowsHide: true })

export function tableReader(start: () => ReaderProcess = startServer): TableReader {
  let child: ReaderProcess | null = null
  let waiting: { resolve: (rows: string) => void; reject: (e: Error) => void } | null = null
  let queue: Promise<unknown> = Promise.resolve()

  function warm(): ReaderProcess {
    if (child) return child
    const c = start()
    child = c
    c.unref()
    for (const s of [c.stdin, c.stdout, c.stderr]) if (s instanceof Socket) s.unref()
    let out = ''
    c.stdout.setEncoding('utf8')
    c.stdout.on('data', (chunk: string) => {
      if (child !== c) return
      out += chunk
      const end = /(?:^|\n)END\n/.exec(out)
      if (!end) return
      const answer = out.slice(0, end.index + end[0].length - 'END\n'.length)
      out = out.slice(end.index + end[0].length)
      const w = waiting
      waiting = null
      if (answer.startsWith('ERR ')) w?.reject(new Error(answer.slice(4).trim()))
      else w?.resolve(answer)
    })
    c.stderr.resume()
    c.stdin.on('error', () => {})
    const gone = (e: Error) => {
      if (child !== c) return
      child = null
      const w = waiting
      waiting = null
      w?.reject(e)
    }
    c.on('error', gone)
    c.on('exit', (code) => gone(new Error(`the process table reader ended (${code})`)))
    return c
  }

  function readOnce(timeoutMs: number): Promise<string> {
    const c = warm()
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting = null
        c.kill()
        if (child === c) {
          child = null
          warm()
        }
        reject(Object.assign(new Error('timed out'), { killed: true }))
      }, timeoutMs)
      waiting = {
        resolve: (rows) => (clearTimeout(timer), resolve(rows)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      }
      c.stdin.write('t\n')
    })
  }

  return {
    warm: () => void warm(),
    stop: () => {
      const c = child
      if (!c) return
      child = null
      const w = waiting
      waiting = null
      c.kill()
      w?.reject(new Error('the process table reader was stopped'))
    },
    read: (timeoutMs) => {
      const r = queue.then(() => readOnce(timeoutMs))
      queue = r.catch(() => {})
      return r
    },
  }
}
