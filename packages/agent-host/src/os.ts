import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32, type PlatformPath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_NAME, APP_SLUG, type HostLogon } from '@cc/protocol'
import { commandInterpreter as rulesCommandInterpreter, pathRules, startFolderRefusal, systemTool as rulesSystemTool, traitsOf, type OsFamily, type OsTraits } from './os/rules.js'
import type { TrashKind } from './os/trash.js'

export type Platform = NodeJS.Platform

export const HOST_PLATFORM: Platform = process.platform

export function familyOf(platform: Platform = HOST_PLATFORM): OsFamily {
  return platform === 'win32' ? 'windows' : 'posix'
}

export function traitsFor(platform: Platform = HOST_PLATFORM): OsTraits {
  return { ...traitsOf(familyOf(platform)), clonesFiles: clonesFiles(platform) }
}

export function startFolder<T extends string | URL | undefined>(cwd: T, platform: Platform = HOST_PLATFORM): T {
  const refusal = typeof cwd === 'string' ? startFolderRefusal(cwd, familyOf(platform), realpathSync.native) : null
  if (refusal !== null) throw new Error(refusal)
  return cwd
}

export function hasPs(platform: Platform = HOST_PLATFORM): boolean {
  return traitsOf(familyOf(platform)).hasPs
}

export function systemTool(segments: readonly string[], env: Record<string, string | undefined> = process.env): string {
  return rulesSystemTool(segments, env)
}

export function commandInterpreter(env: Record<string, string | undefined> = process.env): string {
  return rulesCommandInterpreter(env)
}

export function powershell(env: Record<string, string | undefined> = process.env): string {
  return systemTool(['WindowsPowerShell', 'v1.0', 'powershell.exe'], env)
}

export function trashKind(platform: Platform = HOST_PLATFORM): TrashKind {
  return platform === 'win32' ? 'recycle-bin' : platform === 'darwin' ? 'mac' : 'freedesktop'
}

export function clonesFiles(platform: Platform = HOST_PLATFORM): boolean {
  return platform === 'darwin'
}

export function losesWatchedChanges(platform: Platform = HOST_PLATFORM): boolean {
  return platform === 'darwin'
}

export function usesShippedConpty(platform: Platform = HOST_PLATFORM): boolean {
  return platform === 'win32'
}

export function systemSettingsFolder(app: string, env: Readonly<Record<string, string | undefined>> = process.env, platform: Platform = HOST_PLATFORM): string {
  if (platform === 'win32') return win32.join(env.ProgramData || 'C:\\ProgramData', app)
  return platform === 'darwin' ? `/Library/Application Support/${app}` : `/etc/${app}`
}

export function xdgDataFile(segments: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env, home: string = homedir(), platform: Platform = HOST_PLATFORM): string {
  const path = pathRules(familyOf(platform))
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), ...segments)
}

export function openCodeMatchesAnyCase(platform: Platform = HOST_PLATFORM): boolean {
  return platform === 'win32'
}

export function programFile(name: string, platform: Platform = HOST_PLATFORM): string {
  return platform === 'win32' ? `${name}.exe` : name
}

export function npmMachine(platform: Platform = HOST_PLATFORM, arch: string = process.arch): string {
  return `${platform}-${arch}`
}

export function rustTarget(platform: Platform = HOST_PLATFORM, arch: string = process.arch): string | null {
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : null
  if (!cpu) return null
  if (platform === 'darwin') return `${cpu}-apple-darwin`
  if (platform === 'linux' || platform === 'android') return `${cpu}-unknown-linux-musl`
  if (platform === 'win32') return `${cpu}-pc-windows-msvc`
  return null
}

export function pathsOf(platform: Platform = HOST_PLATFORM): PlatformPath {
  return pathRules(familyOf(platform))
}

export function shippedPath(places: readonly URL[], missing: string, usable: (path: string) => boolean = existsSync): string {
  const paths = places.map((u) => fileURLToPath(u))
  const found = paths.find((p) => usable(p))
  if (!found) throw new Error(`${missing}: ${paths.join(', ')}`)
  return found
}

export function installedCopyPath(
  platform: Platform = HOST_PLATFORM,
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  if (platform === 'darwin') return `/Applications/${APP_NAME}.app`
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local')
    return win32.join(local, 'Programs', APP_NAME)
  }
  return posix.join(home, '.local/share/applications', `${APP_SLUG}.desktop`)
}

export function copySwapMayPrompt(platform: Platform = HOST_PLATFORM): boolean {
  return platform === 'darwin'
}

export function installedCopyVersionSource(
  copy: string,
  platform: Platform = HOST_PLATFORM,
): { kind: 'plutil'; args: string[] } | { kind: 'file'; name: string } | { kind: 'menu-entry' } | null {
  if (platform === 'darwin') {
    return { kind: 'plutil', args: ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', posix.join(copy, 'Contents', 'Info.plist')] }
  }
  if (platform === 'win32') return { kind: 'file', name: 'centralu-version.txt' }
  if (platform === 'linux') return { kind: 'menu-entry' }
  return null
}

export function endsWorkWithJob(platform: Platform = HOST_PLATFORM): boolean {
  return platform === 'win32'
}

export function elevationSource(
  platform: Platform = HOST_PLATFORM,
  env: Record<string, string | undefined> = process.env,
): { kind: 'command'; file: string; args: string[] } | { kind: 'uid' } {
  if (platform === 'win32') return { kind: 'command', file: systemTool(['whoami.exe'], env), args: ['/groups', '/fo', 'csv', '/nh'] }
  return { kind: 'uid' }
}

export function elevatedFromGroups(stdout: string): boolean | null {
  const levels = [...stdout.matchAll(/S-1-16-(\d+)/g)].map((m) => Number(m[1]))
  if (levels.length === 0) return null
  return levels.some((l) => l >= 12288)
}

export function logonFromGroups(stdout: string): HostLogon | null {
  const sids = new Set([...stdout.matchAll(/"(S-1-5-[2346])"/g)].map((m) => m[1]))
  if (sids.has('S-1-5-4')) return 'interactive'
  if (sids.has('S-1-5-2')) return 'network'
  if (sids.has('S-1-5-3')) return 'batch'
  if (sids.has('S-1-5-6')) return 'service'
  return null
}

export function systemStoppingQueries(platform: Platform = HOST_PLATFORM): readonly (readonly string[])[] | null {
  if (platform !== 'linux') return null
  return [
    ['systemctl', 'is-system-running'],
    ['systemctl', '--user', 'is-system-running'],
  ]
}
