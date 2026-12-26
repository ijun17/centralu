import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONPTY_FILES as CONPTY_FILES_JS } from './conpty-files.mjs'
const CONPTY_FILES = CONPTY_FILES_JS as readonly string[]

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export const PIN_FILE = join(ROOT, 'packaging/remote-runtime.json')
export const LAUNCHER_PACKAGE_FILE = join(ROOT, 'packaging/npm/centralu/package.json')

export function remotePlatforms(pinFile = PIN_FILE): string[] {
  return Object.keys((JSON.parse(readFileSync(pinFile, 'utf8')) as { node: { archives: Record<string, unknown> } }).node.archives).sort()
}

export function hostPackageFiles(): string[] {
  return ['host']
}

export function hostPackageDir(platform: string, root = ROOT): string {
  return join(root, 'packaging/npm', `host-${platform}`)
}

export function stageHostPackage(hostSrc: string, pkgDir: string): void {
  const dest = join(pkgDir, 'host')
  rmSync(dest, { recursive: true, force: true })
  cpSync(hostSrc, dest, { recursive: true, dereference: true })
}

export function floorDiffers(bundled: string, launcher: string): string | null {
  if (bundled === launcher) return null
  const versionless = (text: string): string | null => {
    try {
      const m = JSON.parse(text) as { version?: unknown; optionalDependencies?: Record<string, unknown> }
      return JSON.stringify({ ...m, version: null, optionalDependencies: Object.keys(m.optionalDependencies ?? {}) })
    } catch {
      return null
    }
  }
  const a = versionless(bundled)
  return a !== null && a === versionless(launcher)
    ? 'the host was bundled before the version was stamped (bundle it from the stamped tree, as release-npm does)'
    : 'the host was bundled before the Node floor moved'
}

export function hostPackageProblems(pkgDir: string, platform: string, pinFile = PIN_FILE, launcherFile = LAUNCHER_PACKAGE_FILE): string[] {
  const problems: string[] = []
  const manifest = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { name?: string; files?: string[] }
  if (manifest.name !== `@centralu/host-${platform}`) problems.push(`package.json names ${manifest.name}, not @centralu/host-${platform}`)
  const files = hostPackageFiles()
  if (JSON.stringify(manifest.files) !== JSON.stringify(files)) problems.push(`package.json "files" is ${JSON.stringify(manifest.files)}, not ${JSON.stringify(files)}`)
  const host = join(pkgDir, 'host')
  const needed = ['main.mjs', 'sqlite-worker.mjs', 'bundle-info.json', 'node_modules/better-sqlite3/package.json', 'node_modules/node-pty/package.json']
  if (platform.startsWith('win32-')) for (const f of CONPTY_FILES) needed.push(`node_modules/node-pty/prebuilds/${platform}/${f}`)
  for (const rel of needed) {
    if (!existsSync(join(host, rel))) problems.push(`host/${rel} is missing: centralu serve would not start`)
  }
  if (existsSync(join(host, 'bundle-info.json'))) {
    const info = JSON.parse(readFileSync(join(host, 'bundle-info.json'), 'utf8')) as { platform?: string; arch?: string }
    if (`${info.platform}-${info.arch}` !== platform) problems.push(`the host was bundled for ${info.platform}-${info.arch}, not ${platform}`)
  }
  const runtime = join(host, 'remote-runtime.json')
  if (!existsSync(runtime)) problems.push('host/remote-runtime.json is missing: a hub on this version could not install it anywhere')
  else if (readFileSync(runtime, 'utf8') !== readFileSync(pinFile, 'utf8')) problems.push('host/remote-runtime.json differs from packaging/remote-runtime.json: the host was bundled before the Node pin moved')
  const floor = join(host, 'centralu-package.json')
  if (!existsSync(floor)) problems.push('host/centralu-package.json is missing: a hub on this version could not tell which Node a machine needs')
  else {
    const why = floorDiffers(readFileSync(floor, 'utf8'), readFileSync(launcherFile, 'utf8'))
    if (why) problems.push(`host/centralu-package.json differs from packaging/npm/centralu/package.json: ${why}`)
  }
  const extra = readdirSync(pkgDir).filter((n) => ![...files, 'package.json', 'README.md'].includes(n))
  if (extra.length) problems.push(`the package folder holds more than the host: ${extra.join(', ')}`)
  return problems
}
