import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { APP_ID, APP_NAME, APP_SLUG, APP_VERSION } from '../packages/protocol/src/brand.js'

const LEGACY_MARK = 'legacy-name'

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const json = (p: string) => JSON.parse(read(p)) as Record<string, unknown>

const PLACEHOLDER = '0.0.0-dev'
const STAMPED = PLACEHOLDER

describe('the name is decided in one place', () => {
  it('the window title and bundle name match APP_NAME', () => {
    const tauri = json('apps/desktop/src-tauri/tauri.conf.json')
    expect(tauri.productName).toBe(APP_NAME)
    expect((tauri.app as { windows: { title: string }[] }).windows[0]?.title).toBe(APP_NAME)
  })

  it('the bundle identifier matches APP_ID', () => {
    expect(json('apps/desktop/src-tauri/tauri.conf.json').identifier).toBe(APP_ID)
  })

  it('both browser tab titles match APP_NAME', () => {
    for (const p of ['apps/desktop/index.html', 'apps/web/index.html']) {
      expect(read(p), p).toContain(`<title>${APP_NAME}</title>`)
    }
  })

  it('no carrier holds a release version: the placeholder (#1501)', () => {
    expect(APP_VERSION).toBe(STAMPED)
    expect(read('packages/protocol/src/version.generated.ts')).toContain(`export const APP_VERSION: string = '${STAMPED}'`)
    expect(json('apps/desktop/src-tauri/tauri.conf.json').version).toBe(STAMPED)
    expect(json('apps/desktop/package.json').version).toBe(PLACEHOLDER)
    expect(read('apps/desktop/src-tauri/Cargo.toml')).toContain(`[workspace.package]\nversion = "${PLACEHOLDER}"`)
    for (const name of ['centralu', 'centralu-keeper-core']) {
      expect(read('apps/desktop/src-tauri/Cargo.lock'), name).toContain(`name = "${name}"\nversion = "${PLACEHOLDER}"`)
    }
    expect(read('packages/protocol/src/brand.ts')).toMatch(/^import \{ APP_VERSION \} from '\.\/version\.generated\.js'$/m)
    expect(read('packages/protocol/src/brand.ts')).not.toMatch(/^export const APP_VERSION\b/m)
  })

  it('the window and the keeper read the version at run time, never the placeholder compiled in (#1501)', () => {
    const rust = execFileSync('git', ['ls-files', 'apps/desktop/src-tauri/src', 'apps/desktop/src-tauri/keeper/src'], { encoding: 'utf8' }).trim().split('\n').filter((f) => f.endsWith('.rs'))
    expect(rust.length).toBeGreaterThan(10)
    expect(rust.filter((f) => read(f).includes('CARGO_PKG_VERSION'))).toEqual([])
    expect(read('apps/desktop/src-tauri/src/sidecar/mod.rs')).toContain('app.package_info().version.to_string()')
  })

  it('the npm package name and version follow brand.ts', () => {
    const main = json('packaging/npm/centralu/package.json')
    expect(main.name).toBe(APP_SLUG)
    expect(main.version).toBe(STAMPED)

    const platforms = [
      { dir: 'darwin-arm64', bundle: `${APP_NAME}.app`, name: `@${APP_SLUG}/darwin-arm64` },
      { dir: 'linux-arm64', bundle: `${APP_NAME}.AppImage`, name: `@${APP_SLUG}/linux-arm64` },
      { dir: 'linux-x64', bundle: `${APP_NAME}.AppImage`, name: `@${APP_SLUG}/linux-x64` },
      { dir: 'win32-x64', bundle: APP_NAME, name: `@${APP_SLUG}/win32-x64` },
    ]
    for (const { dir, bundle, name } of platforms) {
      const arch = json(`packaging/npm/${dir}/package.json`)
      expect(arch.name, dir).toBe(name)
      expect(arch.version, dir).toBe(STAMPED)
      expect((main.optionalDependencies as Record<string, string>)[arch.name as string], dir).toBe(STAMPED)
      expect(arch.files, dir).toContain(bundle)
    }

    expect(main.os).toEqual(expect.arrayContaining(['darwin', 'linux', 'win32']))
    for (const { dir } of platforms) {
      expect(main.os, dir).toEqual(expect.arrayContaining(json(`packaging/npm/${dir}/package.json`).os as string[]))
    }
    expect(Object.keys(main.optionalDependencies as object).sort()).toEqual(
      platforms.map((p) => p.name).sort(),
    )
  })

  it('the two Linux architectures never receive each other\'s package (#29)', () => {
    for (const [dir, cpu] of [
      ['linux-arm64', 'arm64'],
      ['linux-x64', 'x64'],
    ] as const) {
      const arch = json(`packaging/npm/${dir}/package.json`)
      expect(arch.os, dir).toEqual(['linux'])
      expect(arch.cpu, dir).toEqual([cpu])
    }
  })

  it('the Windows package installs only on x64 Windows (#14)', () => {
    const arch = json('packaging/npm/win32-x64/package.json')
    expect(arch.os).toEqual(['win32'])
    expect(arch.cpu).toEqual(['x64'])
  })

  it('the script that opens the built .app points at the real bundle name', () => {
    const scripts = json('package.json').scripts as Record<string, string>
    for (const [name, cmd] of Object.entries(scripts)) {
      if (cmd.includes('bundle/macos/')) expect(cmd, name).toContain(`bundle/macos/${APP_NAME}.app`)
    }
  })

  it('the old name is not left anywhere', () => {
    const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).trim().split('\n')
    const offenders: string[] = []
    for (const f of files) {
      if (f === 'tooling/brand.test.ts' || f === 'packages/protocol/src/brand.ts' || f === 'apps/desktop/src-tauri/keeper/src/data_folder.rs') continue
      let text: string
      try {
        text = read(f)
      } catch {
        continue
      }
      const stale = text
        .split('\n')
        .map((line, i) => ({ line, i: i + 1 }))
        .filter(({ line }) => /control[ _-]?center/i.test(line))
        .filter(({ line }) => !line.includes(LEGACY_MARK))
        .filter(({ line }) => line.trim() !== 'control-center/')
      if (stale.length > 0) offenders.push(`${f}:${stale.map((s) => s.i).join(',')}`)
    }
    expect(offenders).toEqual([])
  })
})
