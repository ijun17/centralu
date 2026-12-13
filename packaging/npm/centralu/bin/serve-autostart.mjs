import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join, posix } from 'node:path'
import { answerLine, replaceFile, runCaptured } from './serve-util.mjs'
import { serveDataDir } from './serve-files.mjs'
import { askPowershell, detachHow, encodedCommand, wslInterop, PS_MODULE_PATH, windowsArg, windowsPowershell, psText, wslDistro, wslUser } from './serve-windows.mjs'
import { keepLauncher, remoteLayout } from './serve-install.mjs'

export const AUTOSTART_FILE = 'autostart.json'

export const AUTOSTART_ENV = ['CC_DATA_DIR', 'CENTRALU_HOST_ENTRY']

export function autostartHow(platform, env, { interop = wslInterop, systemd = () => existsSync('/run/systemd/system') } = {}) {
  if (platform === 'win32') return 'task'
  if (platform !== 'linux') return null
  if (env.WSL_DISTRO_NAME) return interop() ? 'task' : null
  return systemd() ? 'systemd' : null
}

export function autostartUnsupported(platform, env) {
  if (platform === 'linux' && env.WSL_DISTRO_NAME) {
    return 'Starting Centralu with WSL needs a Windows scheduled task, and this distro cannot run Windows programs (WSL interop is off)'
  }
  if (platform === 'linux') return 'This Linux does not run systemd, so there is no user unit to start Centralu at boot; start `centralu serve` from your own init system'
  return `Starting Centralu at boot is offered on Linux and Windows; on ${platform === 'darwin' ? 'macOS' : platform}, run \`centralu serve --detach\` from a login item or launchd agent of your own`
}

export function pathKey(p, platform) {
  let s = posix.normalize(String(p).replaceAll('\\', '/'))
  if (s.length > 1) s = s.replace(/\/+$/, '')
  return platform === 'win32' ? s.toLowerCase() : s
}

export function autostartName(how, { dataDir, home, env, platform = process.platform, user = null }) {
  const key = pathKey(dataDir, platform)
  const own = key === pathKey(`${home}/.centralu`, platform) ? '' : createHash('sha256').update(key).digest('hex').slice(0, 8)
  if (how === 'systemd') return `centralu-serve${own ? `-${own}` : ''}.service`
  const distro = env.WSL_DISTRO_NAME && wslDistro(env.WSL_DISTRO_NAME)
  const who = user ? ` (${String(user).replace(/[\\/:*?"<>|]/g, '-')})` : ''
  return `Centralu host${who}${distro ? ` (WSL ${distro})` : ''}${own ? ` ${own}` : ''}`
}

function legacyTaskName({ dataDir, home, env, platform = process.platform }) {
  return autostartName('task', { dataDir, home, env, platform })
}

export function autostartLauncher(dataDir, platform, exists = existsSync) {
  const file = platform === 'win32' ? 'centralu.cmd' : 'centralu'
  for (const p of [join(remoteLayout(dataDir).bin, file), join(dataDir, 'bin', file)]) if (exists(p)) return p
  return null
}

function systemdQuote(value, { dollars = false } = {}) {
  const s = String(value)
  if (/[\r\n\0]/.test(s)) throw new Error(`cannot put ${JSON.stringify(s)} in a systemd unit`)
  let q = s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')
  if (dollars) q = q.replaceAll('$', '$$$$')
  return `"${q}"`
}

export function systemdUnit({ launcher, env }) {
  return [
    '# Written by `centralu serve --autostart on`; `centralu serve --autostart off` removes it.',
    '[Unit]',
    'Description=Centralu host (centralu serve)',
    'StartLimitIntervalSec=300',
    'StartLimitBurst=5',
    '',
    '[Service]',
    'Type=simple',
    ...AUTOSTART_ENV.filter((k) => env[k]).map((k) => `Environment=${systemdQuote(`${k}=${env[k]}`)}`),
    `ExecStart=${systemdQuote(launcher, { dollars: true })} serve`,
    'KillMode=mixed',
    'TimeoutStopSec=30',
    'Restart=on-failure',
    'RestartSec=10',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}

export function taskActionScript({ how, launcher, env, distro = null, user = null }) {
  const carried = AUTOSTART_ENV.filter((k) => env[k])
  if (how === 'wmi') return [...carried.map((k) => `$env:${k} = ${psText(env[k])}`), `& ${psText(launcher)} serve`].join('\n')
  const args = ['-d', wslDistro(distro), '-u', wslUser(user), '--cd', '~', '--exec', ...(carried.length ? ['/usr/bin/env', ...carried.map((k) => `${k}=${env[k]}`)] : []), launcher, 'serve']
  for (const a of args) windowsArg(a)
  return [`$a = @(${args.map(psText).join(', ')})`, "& (Join-Path $env:SystemRoot 'System32\\wsl.exe') @a"].join('\n')
}

const TASK_WORD = 'CENTRALU-AUTOSTART'

export function taskScript(action, { name, run = '', legacy = null }) {
  const head = ["$ErrorActionPreference = 'Stop'", PS_MODULE_PATH, '[Console]::OutputEncoding = [Text.Encoding]::UTF8', `$name = ${psText(name)}`]
  const fail = `} catch { "${TASK_WORD}-ERROR $($_.Exception.Message -replace '\\s+', ' ')" }`
  const find = "$t = Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue"
  const mine = [
    '$account = [System.Security.Principal.WindowsIdentity]::GetCurrent()',
    '$sid = $account.User.Value',
    '$me = $account.Name',
    "function Get-Sid($n) { if (\"$n\" -match '^S-1-') { return \"$n\" }; if (-not \"$n\") { return $null }; try { (New-Object System.Security.Principal.NTAccount(\"$n\")).Translate([System.Security.Principal.SecurityIdentifier]).Value } catch { $null } }",
    "function Test-Mine($x) { $x -and $x.Principal -and ((Get-Sid $x.Principal.UserId) -eq $sid) -and \"$($x.Principal.LogonType)\" -eq 'Interactive' -and \"$($x.Principal.RunLevel)\" -eq 'Limited' }",
  ]
  const old = legacy
    ? [`$legacy = ${psText(legacy)}`, "$old = Get-ScheduledTask -TaskName $legacy -TaskPath '\\' -ErrorAction SilentlyContinue"]
    : ['$old = $null']
  const dropOld = "if ($old -and (Test-Mine $old)) { Unregister-ScheduledTask -TaskName $legacy -TaskPath '\\' -Confirm:$false }"
  if (action === 'status') {
    return [
      ...head,
      'try {',
      ...[...mine, ...old, find, 'if (-not $t -and (Test-Mine $old)) { $t = $old }'].map((l) => `  ${l}`),
      `  if (-not $t) { '${TASK_WORD} state none' } elseif (@($t.Triggers | Where-Object { $_ }).Count -eq 0) { '${TASK_WORD} state notrigger' } else { "${TASK_WORD} state $($t.State)" }`,
      fail,
    ].join('\n')
  }
  if (action === 'remove') {
    return [...head, 'try {', ...[...mine, ...old, find, "if ($t) { Unregister-ScheduledTask -TaskName $name -TaskPath '\\' -Confirm:$false }", dropOld].map((l) => `  ${l}`), `  '${TASK_WORD} off'`, fail].join('\n')
  }
  if (action === 'off') {
    const keep = "if ($t -and @($t.Triggers | Where-Object { $_ }).Count -gt 0) { Register-ScheduledTask -TaskName $name -TaskPath '\\' -Action $t.Actions -Principal $t.Principal -Settings $t.Settings -Description $t.Description -Force | Out-Null }"
    return [...head, 'try {', ...[...mine, ...old, find, keep, dropOld].map((l) => `  ${l}`), `  '${TASK_WORD} off'`, fail].join('\n')
  }
  const encoded = encodedCommand(run)
  const want = [
    "$exe = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'",
    `$arg = '-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${encoded}'`,
    '$user = $me',
  ]
  const register = (trigger) => [
    '$a = New-ScheduledTaskAction -Execute $exe -Argument $arg',
    '$p = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited',
    '$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew',
    `$d = ${psText(trigger === 'logon' ? 'Starts the Centralu host (centralu serve) when you sign in. Written by centralu serve --autostart on.' : 'Starts the Centralu host (centralu serve) in your sign-in when a linked computer asks for it. Written by centralu serve --detach; centralu serve --autostart remove removes it.')}`,
    trigger === 'logon'
      ? "Register-ScheduledTask -TaskName $name -TaskPath '\\' -Action $a -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $user) -Principal $p -Settings $s -Description $d -Force | Out-Null"
      : "if (@($keep).Count -gt 0) { Register-ScheduledTask -TaskName $name -TaskPath '\\' -Action $a -Trigger $keep -Principal $p -Settings $s -Description $d -Force | Out-Null } else { Register-ScheduledTask -TaskName $name -TaskPath '\\' -Action $a -Principal $p -Settings $s -Description $d -Force | Out-Null }",
  ]
  if (action === 'signin') {
    return [
      ...head,
      'try {',
      ...mine.map((l) => `  ${l}`),
      "  $all = @(Get-CimInstance Win32_Process -Filter \"Name='explorer.exe'\" | Where-Object { $_.SessionId -gt 0 })",
      '  $owners = @($all | ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid })',
      '  $desk = @($owners | Where-Object { $_.ReturnValue -eq 0 -and $_.Sid -eq $sid })',
      '  $unread = @($owners | Where-Object { $_.ReturnValue -ne 0 }).Count',
      `  if ($desk.Count -eq 0) { "${TASK_WORD} nosession desktops=$($all.Count) unreadable=$unread" } else {`,
      ...[...want, ...old, find, dropOld].map((l) => `    ${l}`),
      '    $acts = @(if ($t) { $t.Actions })',
      '    $same = (Test-Mine $t) -and $acts.Count -eq 1 -and $acts[0].Execute -eq $exe -and $acts[0].Arguments -eq $arg',
      '    if (-not $same) {',
      '      $keep = @(if (Test-Mine $t) { $t.Triggers | Where-Object { $_ } })',
      ...register('keep').map((l) => `      ${l}`),
      `      '${TASK_WORD}-NOTE registered'`,
      '    }',
      "    Start-ScheduledTask -TaskName $name -TaskPath '\\'",
      `    '${TASK_WORD} started'`,
      '  }',
      fail,
    ].join('\n')
  }
  return [...head, 'try {', ...[...mine, ...want, ...old, ...register('logon'), dropOld].map((l) => `  ${l}`), `  '${TASK_WORD} on'`, fail].join('\n')
}

export function parseTaskAnswer(stdout) {
  const text = String(stdout ?? '')
  const e = new RegExp(`${TASK_WORD}-ERROR (.*)`).exec(text)
  if (e) return { ok: false, message: e[1].trim() }
  const m = new RegExp(`${TASK_WORD} (?:state )?(\\S+)`).exec(text)
  if (m) return { ok: true, word: m[1] }
  return { ok: false, message: 'PowerShell did not answer' }
}

export function readAutostartMark(dataDir) {
  try {
    const v = JSON.parse(readFileSync(join(dataDir, AUTOSTART_FILE), 'utf8'))
    if ((v?.how !== 'systemd' && v?.how !== 'task') || typeof v.name !== 'string') return null
    return { how: v.how, name: v.name, linger: typeof v.linger === 'boolean' ? v.linger : null }
  } catch {
    return null
  }
}

function writeAutostartMark(dataDir, mark) {
  mkdirSync(dataDir, { recursive: true })
  const file = join(dataDir, AUTOSTART_FILE)
  replaceFile(file, `${JSON.stringify({ v: 1, ...mark, at: Date.now() })}\n`)
}

function clearAutostartMark(dataDir) {
  rmSync(join(dataDir, AUTOSTART_FILE), { force: true })
}

export function autostartInfo(dataDir, platform, env, how = autostartHow(platform, env)) {
  const mark = readAutostartMark(dataDir)
  const on = how !== null && mark?.how === how
  return { on, how, linger: on && how === 'systemd' ? mark.linger : null }
}

export function lingerMessage(user) {
  return `systemd starts it when ${user} logs in, not at boot, until an administrator runs \`sudo loginctl enable-linger ${user}\` there`
}

function userManagerEnv(env) {
  if (env.XDG_RUNTIME_DIR || typeof process.getuid !== 'function') return env
  const dir = `/run/user/${process.getuid()}`
  return existsSync(dir) ? { ...env, XDG_RUNTIME_DIR: dir } : env
}

async function systemdAutostart(action, { dataDir, env, home, name, run, user }) {
  const dir = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'systemd', 'user')
  const file = join(dir, name)
  const ctlEnv = userManagerEnv(env)
  const ctl = (...args) => run('systemctl', ['--user', ...args], ctlEnv)
  const lingers = async () => {
    const r = await run('loginctl', ['show-user', user, '--property=Linger', '--value'], ctlEnv)
    return r.code === 0 ? r.stdout.trim() === 'yes' : null
  }
  const base = { ok: true, how: 'systemd' }
  if (action === 'status') {
    const on = existsSync(file) && (await ctl('is-enabled', name)).stdout.trim() === 'enabled'
    const linger = on ? await lingers() : null
    if (on) writeAutostartMark(dataDir, { how: 'systemd', name, linger })
    else clearAutostartMark(dataDir)
    return { ...base, on, linger }
  }
  if (action === 'off' || action === 'remove') {
    if (existsSync(file)) {
      await ctl('disable', name)
      rmSync(file, { force: true })
      rmSync(join(dir, 'default.target.wants', name), { force: true })
      await ctl('daemon-reload')
    }
    clearAutostartMark(dataDir)
    return { ...base, on: false, linger: null }
  }
  const launcher = autostartLauncher(dataDir, 'linux')
  if (!launcher) return { ...base, ok: false, on: false, linger: null, message: `there is no Centralu launcher in ${dataDir} to start at boot` }
  mkdirSync(dir, { recursive: true })
  replaceFile(file, systemdUnit({ launcher, env }))
  let r = await ctl('daemon-reload')
  if (r.code === 0) r = await ctl('enable', name)
  if (r.code !== 0) {
    rmSync(file, { force: true })
    await ctl('daemon-reload')
    clearAutostartMark(dataDir)
    const why = String(r.stderr).trim().split(/\r?\n/).at(-1) || `exit ${r.code}`
    return { ...base, ok: false, on: false, linger: null, message: `systemd did not take the unit: ${why}` }
  }
  let linger = await lingers()
  if (linger === false) {
    await run('loginctl', ['--no-ask-password', 'enable-linger', user], ctlEnv)
    linger = await lingers()
  }
  writeAutostartMark(dataDir, { how: 'systemd', name, linger })
  return { ...base, on: true, linger, ...(linger === true ? {} : { message: lingerMessage(user) }) }
}

async function taskAutostart(action, { dataDir, env, home, name, run, user, platform, interop, mounts }) {
  const legacy = legacyTaskName({ dataDir, home, env, platform })
  const detach = detachHow(platform, env, interop)
  const ps = windowsPowershell(detach, env, mounts)
  const base = { ok: true, how: 'task', linger: null }
  if (!ps) return { ...base, ok: false, on: false, message: 'Windows PowerShell is not reachable from this WSL distro' }
  const ask = (script) => askPowershell(ps, script, env, parseTaskAnswer, run)
  if (action === 'status') {
    const a = await ask(taskScript('status', { name, legacy }))
    if (!a.ok) return { ...base, ok: false, on: readAutostartMark(dataDir)?.how === 'task', message: `Task Scheduler did not answer: ${a.message}` }
    const on = a.word !== 'none' && a.word !== 'Disabled' && a.word !== 'notrigger'
    if (on) writeAutostartMark(dataDir, { how: 'task', name, linger: null })
    else clearAutostartMark(dataDir)
    return { ...base, on }
  }
  if (action === 'off' || action === 'remove') {
    const a = await ask(taskScript(action, { name, legacy }))
    if (!a.ok) return { ...base, ok: false, on: true, message: `Task Scheduler did not ${action === 'off' ? 'change' : 'remove'} the task "${name}": ${a.message}` }
    clearAutostartMark(dataDir)
    return { ...base, on: false }
  }
  const launcher = autostartLauncher(dataDir, platform)
  if (!launcher) return { ...base, ok: false, on: false, message: `there is no Centralu launcher in ${dataDir} to start at sign-in` }
  const runScript = taskActionScript({ how: detach, launcher, env, distro: env.WSL_DISTRO_NAME ?? null, user })
  const a = await ask(taskScript('on', { name, run: runScript, legacy }))
  if (!a.ok) return { ...base, ok: false, on: false, message: `Task Scheduler did not take the task: ${a.message}` }
  writeAutostartMark(dataDir, { how: 'task', name, linger: null })
  return { ...base, on: true }
}

export async function startInSignIn({ dataDir, env, home, platform = process.platform, run = runCaptured, user = env.USERNAME || userInfo().username }) {
  if (platform !== 'win32' || env.WSL_DISTRO_NAME) return { started: false, reason: 'not_windows' }
  if (env.CENTRALU_SIGNIN_TASK === 'off') return { started: false, reason: 'off' }
  const launcher = autostartLauncher(dataDir, platform)
  if (!launcher) return { started: false, reason: 'no_launcher' }
  const ps = windowsPowershell('wmi', env)
  if (!ps) return { started: false, reason: 'error', message: 'Windows PowerShell is not reachable' }
  const name = autostartName('task', { dataDir, home, env, platform, user })
  const runScript = taskActionScript({ how: 'wmi', launcher, env })
  const parse = (out) => {
    const m = /nosession desktops=(\d+)(?: unreadable=(\d+))?/.exec(String(out ?? ''))
    return { ...parseTaskAnswer(out), ...(m ? { desktops: Number(m[1]), unreadable: Number(m[2] ?? 0) } : {}) }
  }
  const a = await askPowershell(ps, taskScript('signin', { name, run: runScript, legacy: legacyTaskName({ dataDir, home, env, platform }) }), env, parse, run)
  if (!a.ok) return { started: false, reason: 'error', message: a.message }
  if (a.word === 'started') return { started: true, name }
  if (a.word === 'nosession') return { started: false, reason: 'nosession', ...(a.desktops !== undefined ? { desktops: a.desktops, unreadable: a.unreadable } : {}) }
  return { started: false, reason: 'error', message: `Task Scheduler answered ${a.word}` }
}

export async function runAutostart({
  env,
  home,
  action,
  cliPath,
  platform = process.platform,
  interop = wslInterop,
  how = autostartHow(platform, env, { interop }),
  mounts = undefined,
  run = runCaptured,
  user = userInfo().username,
  write = (line) => process.stdout.write(line),
}) {
  const dataDir = serveDataDir(env, home)
  keepLauncher(dataDir, cliPath, env)
  const report = (a) => answerLine(write, 'autostart', a)
  if (how === null) {
    clearAutostartMark(dataDir)
    return report({ ok: action !== 'on', on: false, how: null, linger: null, ...(action === 'off' || action === 'remove' ? {} : { message: autostartUnsupported(platform, env) }) })
  }
  try {
    const name = autostartName(how, { dataDir, home, env, platform, user })
    const opts = { dataDir, env, home, name, run, user, platform, interop, mounts }
    return report(how === 'systemd' ? await systemdAutostart(action, opts) : await taskAutostart(action, opts))
  } catch (e) {
    return report({ ok: false, on: readAutostartMark(dataDir)?.how === how, how, linger: null, message: e?.message ?? String(e) })
  }
}
