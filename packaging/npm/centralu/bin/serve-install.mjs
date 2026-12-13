import { chmodSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { replaceFile, say } from './serve-util.mjs'

export function launcherScript(platform, execPath, cliPath) {
  if (platform === 'win32') {
    const lit = (v) => String(v).replaceAll('%', '%%')
    return [
      '@echo off',
      "rem Written by `centralu serve`: reaches this install without npm's folder on PATH.",
      'setlocal',
      'set "CENTRALU_CP="',
      `for /f "tokens=2 delims=:." %%c in ('%SystemRoot%\\System32\\chcp.com') do set /a "CENTRALU_CP=%%c" >nul 2>&1`,
      '%SystemRoot%\\System32\\chcp.com 65001 >nul 2>&1',
      `(if defined CENTRALU_CP %SystemRoot%\\System32\\chcp.com %CENTRALU_CP% >nul 2>&1) & "${lit(execPath)}" "${lit(cliPath)}" %*`,
      'exit /b %ERRORLEVEL%',
      '',
    ].join('\r\n')
  }
  const q = (v) => `'${String(v).replaceAll("'", "'\\''")}'`
  return (
    '#!/bin/sh\n' +
    "# Written by `centralu serve`: reaches this install from a shell whose PATH has neither npm's global\n" +
    '# folder nor node (a non-interactive SSH session). Rewritten when node or the package moves.\n' +
    `exec ${q(execPath)} ${q(cliPath)} "$@"\n`
  )
}

export function ensureLauncher(dataDir, { platform = process.platform, execPath = process.execPath, cliPath }) {
  const file = join(dataDir, 'bin', platform === 'win32' ? 'centralu.cmd' : 'centralu')
  const want = launcherScript(platform, execPath, cliPath)
  let have = null
  try {
    have = readFileSync(file, 'utf8')
  } catch {}
  if (have !== want) {
    mkdirSync(dirname(file), { recursive: true })
    replaceFile(file, want, { mode: 0o755 })
  }
  if (platform !== 'win32' && (statSync(file).mode & 0o777) !== 0o755) chmodSync(file, 0o755)
  return file
}

export function keepLauncher(dataDir, cliPath, env) {
  if (!cliPath || env?.CENTRALU_MANAGED === '1') return
  try {
    ensureLauncher(dataDir, { cliPath })
  } catch (e) {
    say(`could not write the launcher in ${join(dataDir, 'bin')}: ${e.message}`)
  }
}

export function remoteLayout(dataDir) {
  const root = join(dataDir, 'remote')
  return {
    root,
    current: join(root, 'current'),
    previous: join(root, 'previous'),
    versions: join(root, 'versions'),
    node: join(root, 'node'),
    bin: join(root, 'bin'),
  }
}

export const POINTER_WORD = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/

export function parsePointer(text) {
  const m = /^\s*(\S+)[ \t]+(\S+)\s*$/.exec(String(text ?? ''))
  if (!m || !POINTER_WORD.test(m[1]) || !POINTER_WORD.test(m[2])) return null
  return { version: m[1], node: m[2] }
}

function installSource(versionDir) {
  try {
    const s = JSON.parse(readFileSync(join(versionDir, 'install.json'), 'utf8')).source
    if (s?.kind === 'dev' && typeof s.commit === 'string' && /^[0-9a-f]{7,64}$/.test(s.commit)) return { kind: 'dev', commit: s.commit, dirty: s.dirty === true }
  } catch {}
  return null
}

export function installInfo(dataDir, env, nodeVersion = process.versions.node) {
  const l = remoteLayout(dataDir)
  const read = (file) => {
    let p
    try {
      p = parsePointer(readFileSync(file, 'utf8'))
    } catch {
      return null
    }
    const source = p && installSource(join(l.versions, p.version))
    return p && source ? { ...p, source } : p
  }
  return { managed: env.CENTRALU_MANAGED === '1', current: read(l.current), previous: read(l.previous), node: nodeVersion, lastSwitch: lastSwitchOf(l.root) }
}

function lastSwitchOf(root) {
  try {
    const s = JSON.parse(readFileSync(join(root, 'switch.json'), 'utf8'))
    return typeof s?.id === 'string' ? { id: s.id, ended: typeof s.outcome === 'string', seen: s.seen === true } : null
  } catch {
    return null
  }
}

export function managedLauncherScript(platform) {
  if (platform === 'win32') {
    return (
      [
        '@echo off',
        'rem The Centralu launcher for the install the app manages over SSH. It never changes: it reads',
        'rem "current" at every start, so switching versions replaces that file and never this one.',
        'setlocal',
        'set "CENTRALU_REMOTE=%~dp0.."',
        'set "CENTRALU_LINE="',
        'set "CENTRALU_V="',
        'set "CENTRALU_N="',
        'set /p CENTRALU_LINE=<"%CENTRALU_REMOTE%\\current"',
        'for /f "tokens=1,2" %%a in ("%CENTRALU_LINE%") do (set "CENTRALU_V=%%a" & set "CENTRALU_N=%%b")',
        'if not defined CENTRALU_N goto none',
        'echo %CENTRALU_V% %CENTRALU_N%| findstr /r /c:"^[0-9A-Za-z][0-9A-Za-z.+-]* [0-9A-Za-z][0-9A-Za-z.+-]*$" >nul || goto none',
        'set CENTRALU_MANAGED=1',
        '"%CENTRALU_REMOTE%\\node\\v%CENTRALU_N%\\node.exe" "%CENTRALU_REMOTE%\\versions\\%CENTRALU_V%\\node_modules\\centralu\\bin\\centralu.mjs" %*',
        'exit /b %ERRORLEVEL%',
        ':none',
        'echo Centralu: no version is installed in %CENTRALU_REMOTE% 1>&2',
        'exit /b 1',
      ].join('\r\n') + '\r\n'
    )
  }
  return [
    '#!/bin/sh',
    '# The Centralu launcher for the install the app manages over SSH. It never changes: it reads',
    '# `current` at every start, so switching versions replaces that file and never this one.',
    'remote=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P) || exit 1',
    'v= n=',
    'read -r v n < "$remote/current" 2>/dev/null',
    'case "$v" in ""|[!0-9A-Za-z]*|*[!0-9A-Za-z.+-]*) echo "Centralu: no version is installed in $remote" >&2; exit 1 ;; esac',
    'case "$n" in ""|[!0-9A-Za-z]*|*[!0-9A-Za-z.+-]*) echo "Centralu: no version is installed in $remote" >&2; exit 1 ;; esac',
    'CENTRALU_MANAGED=1',
    'export CENTRALU_MANAGED',
    'exec "$remote/node/v$n/bin/node" "$remote/versions/$v/node_modules/centralu/bin/centralu.mjs" "$@"',
    '',
  ].join('\n')
}
