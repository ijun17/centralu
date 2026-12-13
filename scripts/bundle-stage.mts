import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMain } from './is-main.mjs'

import { MANIFEST_NAME, throwawayKey, verifyContent, writeContentManifest, type SigningKey, type TrustedKey } from './content-manifest.mjs'
import {
  APP_DIR_NAME,
  build as buildShell,
  cdhashOf,
  fetchPinned,
  lockEntryFor,
  plistShellVersion,
  readLock,
  shellPlatform,
  shellVersionInSource,
  TAURI_DIR,
  type LockEntry,
} from './shell-bundle.mjs'

export const SHELL_IN_BUNDLE = 'Contents/Resources/shell'
export const SHELL_DESCRIPTOR = 'shell.json'
export const CONTENT_IN_BUNDLE = 'Contents/Resources/content'
export const KEEPER_EXE = 'centralu-keeper'
export const KEEPER_IN_BUNDLE = `Contents/MacOS/${KEEPER_EXE}`
export const HOST_IN_BUNDLE = 'Contents/Resources/resources/host'

export interface ShellDescriptor {
  format: 1
  version: number
  tree: string
  pinned: boolean
}

export interface CarriedShell {
  app: string
  version: number
  pinned: boolean
  lock?: LockEntry
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

export function treeHash(dir: string): string {
  const files: { rel: string; abs: string; exec: boolean }[] = []
  const walk = (d: string, prefix: string) => {
    for (const name of readdirSync(d)) {
      if (/\p{Cc}/u.test(name)) throw new Error(`${JSON.stringify(name)} in ${d} has a control character`)
      const abs = join(d, name)
      const rel = prefix ? `${prefix}/${name}` : name
      const st = lstatSync(abs)
      if (st.isDirectory()) walk(abs, rel)
      else if (st.isFile()) files.push({ rel, abs, exec: (st.mode & 0o111) !== 0 })
      else throw new Error(`${rel} is not a regular file or a folder`)
    }
  }
  walk(dir, '')
  files.sort((a, b) => Buffer.compare(Buffer.from(a.rel, 'utf8'), Buffer.from(b.rel, 'utf8')))
  return sha256(files.map((f) => `${f.exec ? 'x' : '-'} ${sha256(readFileSync(f.abs))} ${f.rel}\n`).join(''))
}

export async function shellToCarry(opts: { usePinned: boolean; out: string; targetDir: string; lock?: LockEntry[] }): Promise<CarriedShell> {
  const version = shellVersionInSource()
  const entry = opts.usePinned ? lockEntryFor(version, shellPlatform(), opts.lock ?? readLock()) : undefined
  rmSync(opts.out, { recursive: true, force: true })
  mkdirSync(opts.out, { recursive: true })
  if (!entry) {
    const built = buildShell({ out: opts.out, release: true, targetDir: opts.targetDir })
    return { app: built.app, version: built.version, pinned: false }
  }
  const zip = await fetchPinned(entry, join(opts.out, 'pinned.zip'))
  execFileSync('/usr/bin/ditto', ['-x', '-k', zip, opts.out])
  const app = join(opts.out, APP_DIR_NAME)
  const cdhash = cdhashOf(app)
  if (cdhash !== entry.cdhash) throw new Error(`the pinned shell's cdhash is ${cdhash}; shell.lock pins ${entry.cdhash}`)
  const inPlist = plistShellVersion(readFileSync(join(app, 'Contents/Info.plist'), 'utf8'))
  if (inPlist !== entry.version) throw new Error(`the pinned shell says version ${inPlist}; shell.lock says ${entry.version}`)
  return { app, version: entry.version, pinned: true, lock: entry }
}

export function stageContent(dir: string, opts: { bundle: string; key: SigningKey; platform: string; appVersion: string }): Buffer {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  cpSync(join(opts.bundle, HOST_IN_BUNDLE), join(dir, 'host'), { recursive: true, dereference: true })
  cpSync(join(opts.bundle, KEEPER_IN_BUNDLE), join(dir, KEEPER_EXE))
  chmodSync(join(dir, KEEPER_EXE), 0o755)
  return writeContentManifest(dir, { appVersion: opts.appVersion, platform: opts.platform }, opts.key).manifest
}

const DITTO_CLEAN = ['--norsrc', '--noextattr', '--noqtn', '--noacl']

export function stageBundle(bundle: string, opts: { shell: CarriedShell; contentDir: string }): void {
  const shellDir = join(bundle, SHELL_IN_BUNDLE)
  const contentDir = join(bundle, CONTENT_IN_BUNDLE)
  rmSync(shellDir, { recursive: true, force: true })
  rmSync(contentDir, { recursive: true, force: true })
  mkdirSync(shellDir, { recursive: true })
  execFileSync('/usr/bin/ditto', [...DITTO_CLEAN, opts.shell.app, join(shellDir, APP_DIR_NAME)])
  const descriptor: ShellDescriptor = { format: 1, version: opts.shell.version, tree: treeHash(opts.shell.app), pinned: opts.shell.pinned }
  writeFileSync(join(shellDir, SHELL_DESCRIPTOR), `${JSON.stringify(descriptor, null, 2)}\n`)
  execFileSync('/usr/bin/ditto', [...DITTO_CLEAN, opts.contentDir, contentDir])
  execFileSync(
    '/usr/bin/codesign',
    ['--force', '--sign', '-', '--preserve-metadata=identifier,entitlements,requirements,flags,runtime', bundle],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  )
}

export function checkStaged(bundle: string, opts: { keys: TrustedKey[]; platform: string; manifest: Buffer; lock?: LockEntry }): ShellDescriptor {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: ['ignore', 'ignore', 'inherit'] })
  const shellApp = join(bundle, SHELL_IN_BUNDLE, APP_DIR_NAME)
  const descriptor = JSON.parse(readFileSync(join(bundle, SHELL_IN_BUNDLE, SHELL_DESCRIPTOR), 'utf8')) as ShellDescriptor
  if (descriptor.format !== 1 || typeof descriptor.pinned !== 'boolean') throw new Error(`${SHELL_DESCRIPTOR} is malformed`)
  const tree = treeHash(shellApp)
  if (tree !== descriptor.tree) throw new Error(`the shell in the bundle hashes to ${tree}, ${SHELL_DESCRIPTOR} says ${descriptor.tree}`)
  const version = plistShellVersion(readFileSync(join(shellApp, 'Contents/Info.plist'), 'utf8'))
  if (version !== descriptor.version) throw new Error(`the shell in the bundle is version ${version}, ${SHELL_DESCRIPTOR} says ${descriptor.version}`)
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', shellApp], { stdio: ['ignore', 'ignore', 'inherit'] })
  if (descriptor.pinned) {
    if (!opts.lock) throw new Error('a pinned shell is checked against its lock entry')
    const cdhash = cdhashOf(shellApp)
    if (cdhash !== opts.lock.cdhash) throw new Error(`the shell in the bundle has cdhash ${cdhash}; shell.lock pins ${opts.lock.cdhash}`)
  }
  const content = join(bundle, CONTENT_IN_BUNDLE)
  verifyContent(content, { keys: opts.keys, platform: opts.platform })
  if (!readFileSync(join(content, MANIFEST_NAME)).equals(opts.manifest)) throw new Error('the manifest in the bundle is not the one that was signed')
  return descriptor
}

async function stageLocal(bundle: string, targetDir: string): Promise<void> {
  if (process.platform !== 'darwin') throw new Error('the shell is staged into macOS bundles only')
  if (!existsSync(join(bundle, KEEPER_IN_BUNDLE))) throw new Error(`no ${KEEPER_IN_BUNDLE} in ${bundle}`)
  const release = join(TAURI_DIR, 'target/release')
  const shell = await shellToCarry({ usePinned: false, out: join(release, 'carried-shell'), targetDir })
  const key = throwawayKey()
  const platform = `${process.platform}-${process.arch}`
  const contentDir = join(release, 'content')
  const plist = readFileSync(join(bundle, 'Contents/Info.plist'), 'utf8')
  const appVersion = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1]
  if (!appVersion) throw new Error(`no CFBundleShortVersionString in ${bundle}/Contents/Info.plist`)
  const manifest = stageContent(contentDir, { bundle, key, platform, appVersion })
  stageBundle(bundle, { shell, contentDir })
  checkStaged(bundle, { keys: [{ name: 'throwaway', keyId: key.keyId, publicKey: key.publicKey }], platform, manifest })
  console.log(`staged shell ${shell.version} (unpinned) and content signed with a throwaway key into ${bundle}`)
  console.log('  this build starts its keeper directly; the reason is in keeper.log (docs/plans/thin-shell.md §10.2)')
}

if (isMain(import.meta.url)) {
  const bundle = process.argv[2]
  const i = process.argv.indexOf('--target-dir')
  const targetDir = i === -1 ? join(TAURI_DIR, 'target') : process.argv[i + 1]
  if (!bundle || !targetDir) {
    console.error('usage: bundle-stage.mts <Centralu.app> [--target-dir <dir>]')
    process.exit(2)
  }
  await stageLocal(bundle, targetDir).catch((e: Error) => {
    console.error(`bundle-stage: ${e.message}`)
    process.exit(1)
  })
}

