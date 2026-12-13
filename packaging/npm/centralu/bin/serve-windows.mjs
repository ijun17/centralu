import { existsSync, readFileSync } from 'node:fs'
import { systemRoot } from './platform.mjs'
import { runCaptured } from './serve-util.mjs'

export function detachHow(platform, env, interop = wslInterop) {
  if (platform === 'win32') return 'wmi'
  if (platform === 'linux' && env.WSL_DISTRO_NAME && interop()) return 'wsl'
  return 'setsid'
}

export function wslInterop() {
  return existsSync('/proc/sys/fs/binfmt_misc/WSLInterop') || existsSync('/proc/sys/fs/binfmt_misc/WSLInterop-late')
}

export async function ownLogon(env, run = runCaptured) {
  const r = await run(windowsTool('wmi', env, ['System32', 'whoami.exe']), ['/groups', '/fo', 'csv', '/nh'], env).catch(() => null)
  const out = String(r?.stdout ?? '')
  if (/"S-1-5-4"/.test(out)) return 'interactive'
  if (/"S-1-5-2"/.test(out)) return 'network'
  if (/"S-1-5-3"/.test(out)) return 'batch'
  if (/"S-1-5-6"/.test(out)) return 'service'
  return null
}

export function wslDistro(distro) {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(distro ?? '')) throw new Error(`not a WSL distro name: ${distro}`)
  return distro
}

export function wslUser(user) {
  if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/.test(user ?? '')) throw new Error(`cannot name the user ${user} to wsl.exe`)
  return user
}

export function windowsArg(arg) {
  const s = String(arg)
  if (/["\r\n\0]/.test(s)) throw new Error(`cannot pass ${JSON.stringify(s)} on a Windows command line`)
  return `"${s.replace(/(\\+)$/, '$1$1')}"`
}

export function wslCommandLine({ distro, user, cwd, execPath, args }) {
  return ['wsl.exe', '-d', wslDistro(distro), '-u', wslUser(user), '--cd', windowsArg(cwd), '--exec', ...[execPath, ...args].map(windowsArg)].join(' ')
}

export const PS_MODULE_PATH = "if ($env:PSModulePath -match '\\x5cPowerShell\\x5c') { $env:PSModulePath = \"$env:ProgramFiles\\WindowsPowerShell\\Modules;$PSHOME\\Modules\" }"

export function psText(s) {
  return `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(String(s), 'utf8').toString('base64')}')))`
}

export function wmiScript({ commandLine, cwd = null }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    PS_MODULE_PATH,
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `$a = @{ CommandLine = ${psText(commandLine)} }`,
    ...(cwd ? [`$a.CurrentDirectory = ${psText(cwd)}`] : []),
    'try { $a.ProcessStartupInformation = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 } } catch { }',
    'try {',
    '  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $a',
    "  if ($r.ReturnValue -eq 21 -and $a.ContainsKey('ProcessStartupInformation')) { $a.Remove('ProcessStartupInformation'); $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $a }",
    '  "CENTRALU-WMI $($r.ReturnValue) $($r.ProcessId)"',
    '} catch { "CENTRALU-WMI-ERROR $($_.Exception.Message)" }',
  ].join('\n')
}

const WMI_CODES = { 2: 'access denied', 3: 'insufficient privilege', 8: 'unknown failure', 9: 'path not found', 21: 'invalid parameter' }

export function parseWmiAnswer(stdout) {
  const text = String(stdout ?? '')
  const m = /CENTRALU-WMI (\d+) (\d*)/.exec(text)
  if (m) {
    const rv = Number(m[1])
    if (rv === 0 && Number(m[2]) > 0) return { ok: true, pid: Number(m[2]) }
    return { ok: false, message: `WMI's Win32_Process.Create returned ${rv}${WMI_CODES[rv] ? ` (${WMI_CODES[rv]})` : ''}` }
  }
  const e = /CENTRALU-WMI-ERROR (.*)/.exec(text)
  if (e) return { ok: false, message: `WMI refused to create the process: ${e[1].trim()}` }
  return { ok: false, message: 'PowerShell did not answer the WMI request' }
}

export function wmiBlockedMessage(detail) {
  return (
    `Windows did not start Centralu through WMI (${detail}). Some managed Windows machines block it ` +
    '(Microsoft Defender\'s attack surface reduction rule "Block process creations originating from PSExec and WMI commands"). ' +
    'Centralu can run there while this computer is linked instead, and stops when the link does.'
  )
}

export function windowsPowershell(how, env, mounts) {
  return windowsTool(how, env, ['System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'], mounts)
}

export function windowsTool(how, env, rel, mounts = () => readFileSync('/proc/mounts', 'utf8')) {
  if (how === 'wmi') return [systemRoot(env), ...rel].join('\\')
  let text = ''
  try {
    text = mounts()
  } catch {}
  for (const line of text.split('\n')) {
    const [, at, type] = line.split(' ')
    if (!at || !(type === '9p' || type === 'drvfs')) continue
    const candidate = [at, 'Windows', ...rel].join('/')
    if (existsSync(candidate)) return candidate
  }
  return null
}

export function encodedCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export async function askPowershell(ps, script, env, parse, run = runCaptured) {
  const r = await run(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand(script)], env)
  const a = parse(r.stdout)
  return a.ok || r.stdout.trim() || !r.stderr.trim() ? a : { ok: false, message: r.stderr.trim().split(/\r?\n/).at(-1) }
}
