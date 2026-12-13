import { posix, win32 } from 'node:path'

export const APP_NAME = 'Centralu'

export const TARGETS = {
  'darwin-arm64': { pkg: '@centralu/darwin-arm64', artifact: `${APP_NAME}.app` },
  'linux-arm64': { pkg: '@centralu/linux-arm64', artifact: `${APP_NAME}.AppImage` },
  'linux-x64': { pkg: '@centralu/linux-x64', artifact: `${APP_NAME}.AppImage` },
  'win32-x64': { pkg: '@centralu/win32-x64', artifact: APP_NAME },
}

export function targetFor(platform, arch) {
  return TARGETS[`${platform}-${arch}`] ?? null
}

export function renameWaitsForReaders(platform = process.platform) {
  return platform === 'win32'
}

export function executableIn(platform, app) {
  return platform === 'win32' ? win32.join(app, 'centralu.exe') : app
}

export function hostDirIn(platform, app) {
  if (platform === 'darwin') return posix.join(app, 'Contents', 'Resources', 'resources', 'host')
  if (platform === 'win32') return win32.join(app, 'resources', 'host')
  return posix.join(posix.dirname(app), 'host')
}

export const HOST_PACKAGES = {
  'linux-arm64': '@centralu/host-linux-arm64',
  'linux-x64': '@centralu/host-linux-x64',
  'win32-x64': '@centralu/host-win32-x64',
}

export function findHostEntry(platform, arch, { resolveRoot, exists }) {
  const join = platform === 'win32' ? win32.join : posix.join
  const target = targetFor(platform, arch)
  const hostOnly = HOST_PACKAGES[`${platform}-${arch}`]
  const places = []
  if (target) places.push({ pkg: target.pkg, dir: (root) => hostDirIn(platform, join(root, target.artifact)) })
  if (hostOnly) places.push({ pkg: hostOnly, dir: (root) => join(root, 'host') })
  let missingHost = null
  for (const place of places) {
    const root = resolveRoot(place.pkg)
    if (!root) continue
    const entry = join(place.dir(root), 'main.mjs')
    if (exists(entry)) return { entry }
    missingHost ??= { pkg: place.pkg, entry }
  }
  return missingHost ? { missingHost } : { missingPackage: true }
}

export function launchPlan(platform, app, args, home) {
  if (platform === 'darwin') {
    return {
      command: 'open',
      args: ['-a', app, ...(args.length ? ['--args', ...args] : [])],
      options: { stdio: 'inherit' },
      attached: true,
    }
  }
  if (platform === 'win32') {
    return {
      command: executableIn(platform, app),
      args,
      options: { detached: true, stdio: 'ignore', windowsHide: false, cwd: home },
      attached: false,
    }
  }
  return { command: app, args, options: { stdio: 'inherit' }, attached: true }
}

export function windowsInstall(env, home) {
  const local = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local')
  const roaming = env.APPDATA || win32.join(home, 'AppData', 'Roaming')
  const dir = win32.join(local, 'Programs', APP_NAME)
  return {
    dir,
    shortcut: win32.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${APP_NAME}.lnk`),
    exe: win32.join(dir, 'centralu.exe'),
    versionFile: win32.join(dir, 'centralu-version.txt'),
  }
}

export function asideCopies(names) {
  const prefix = `${APP_NAME}.old-`.toLowerCase()
  return names.filter((n) => n.toLowerCase().startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length)))
}

export function installedPaths(platform, env, home) {
  if (platform === 'darwin') return [`/Applications/${APP_NAME}.app`]
  if (platform === 'win32') {
    const w = windowsInstall(env, home)
    return [w.dir, w.shortcut]
  }
  return [posix.join(home, '.local/share/applications/centralu.desktop')]
}

export function systemRoot(env) {
  return env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows'
}

export function shortcutCommand(env, { shortcut, target, workdir }) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'New-Item -ItemType Directory -Force -Path (Split-Path -Parent $env:CENTRALU_SHORTCUT) | Out-Null',
    '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:CENTRALU_SHORTCUT)',
    '$s.TargetPath = $env:CENTRALU_TARGET',
    '$s.WorkingDirectory = $env:CENTRALU_WORKDIR',
    '$s.IconLocation = "$env:CENTRALU_TARGET,0"',
    `$s.Description = "${APP_NAME}"`,
    '$s.Save()',
  ].join('; ')
  return {
    command: win32.join(systemRoot(env), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    env: { ...env, CENTRALU_SHORTCUT: shortcut, CENTRALU_TARGET: target, CENTRALU_WORKDIR: workdir },
  }
}

export function npmCommand(platform, args) {
  for (const a of args) {
    if (!/^[\w@./:+-]+$/.test(a)) throw new Error(`refusing to pass an unexpected argument to npm: ${JSON.stringify(a)}`)
  }
  return platform === 'win32'
    ? { command: 'npm', args, options: { stdio: 'inherit', shell: true } }
    : { command: 'npm', args, options: { stdio: 'inherit' } }
}

export const WEBVIEW2_DOWNLOAD = 'https://developer.microsoft.com/microsoft-edge/webview2/'
const WEBVIEW2_BOOTSTRAPPER = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703'

const WEBVIEW2_CLIENT = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'

export const WEBVIEW2_KEYS = [
  `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
  `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
  `HKCU\\Software\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
]

export function regExe(env) {
  return win32.join(systemRoot(env), 'System32', 'reg.exe')
}

export function parseRegPv(stdout) {
  const m = /^\s*pv\s+REG_SZ\s+(\S*)\s*$/im.exec(String(stdout ?? ''))
  const v = m?.[1] ?? ''
  return v && v !== '0.0.0.0' ? v : null
}

export function webview2Status(env, query) {
  if (env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER) return { state: 'present', version: 'fixed' }
  let unknown = false
  for (const key of WEBVIEW2_KEYS) {
    const out = query(key)
    if (out === undefined) {
      unknown = true
      continue
    }
    const version = parseRegPv(out)
    if (version) return { state: 'present', version }
  }
  return { state: unknown ? 'unknown' : 'missing' }
}

export function webview2MissingMessage() {
  return (
    `${APP_NAME} needs the Microsoft Edge WebView2 Runtime, and it is not installed on this machine.\n` +
    'Windows 11 includes it; some Windows 10 installs do not.\n' +
    `Install the "Evergreen Bootstrapper" from ${WEBVIEW2_DOWNLOAD}\n` +
    `(direct download: ${WEBVIEW2_BOOTSTRAPPER}),\n` +
    'then run `centralu` again.'
  )
}

export function earlyExitMessage(code, home) {
  return (
    `${APP_NAME} exited right after starting (exit code ${code}).\n` +
    `- If no window appeared, check the WebView2 Runtime: ${WEBVIEW2_DOWNLOAD}\n` +
    `- The host log is ${win32.join(home, '.centralu', 'host.log')}\n` +
    'Please report it at https://github.com/ijun17/centralu/issues/14 with that log.'
  )
}

export function busyMessage(path) {
  return (
    `Windows would not replace ${path} — ${APP_NAME} is probably still running.\n` +
    'Quit it (close the window and choose Quit), then run the command again.'
  )
}

export function isBusyError(e) {
  return e?.code === 'EBUSY' || e?.code === 'EPERM' || e?.code === 'EACCES' || e?.code === 'ENOTEMPTY'
}

export function bundleVersionCommand(bundle) {
  return { command: '/usr/bin/plutil', args: ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', posix.join(bundle, 'Contents', 'Info.plist')] }
}
