import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { jsBytesOf, judgeBundle, readBundleBase, readDeclarations, writeBundleRecord } from './bundle-budget.mjs'
import { SLOW } from './test-timing.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const REQUIRED = [
  { needle: '--color-surface-floor', why: '@theme token (the palette itself)' },
  { needle: '.keycap', why: '@layer components (a signature element)' },
  { needle: 'bg-surface-floor', why: 'a utility used by packages/ui components' },
  { needle: 'text-ink-muted', why: 'text hierarchy' },
  { needle: 'border-line', why: 'a border' },
  { needle: 'bg-diff-add-bg', why: 'a diff addition background (chromatic exception)' },
  { needle: '--color-term-bg', why: 'a token only script reads (the terminal theme)' },
  { needle: '--color-term-bright-white', why: 'the last ANSI colour, the same' },
  { needle: '--shadow-modal', why: 'a shadow token reached through shadow-(--shadow-modal)' },
  { needle: 'cc-mark', why: 'the four looks of a session mark (data-look on .cc-mark)' },
  { needle: 'cc-panel', why: 'the four looks of a panel border (data-look on .cc-panel)' },
  { needle: 'cc-chip', why: 'the inner shadow on a session marker chip (@layer components)' },
  { needle: 'rounded-bubble', why: 'a corner from the radius scale (--radius-bubble)' },
]

let css = ''
let js = ''
let jsBytes = 0
let outDir = ''
const declarations = readDeclarations(ROOT)

beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), 'cc-css-'))
  execFileSync(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: join(ROOT, 'apps/web'),
    stdio: 'pipe',
    env: { ...process.env, NODE_ENV: 'production' },
  })
  const assets = join(outDir, 'assets')
  const files = readdirSync(assets).filter((f) => f.endsWith('.css'))
  expect(files.length, 'no CSS file in the build output').toBeGreaterThan(0)
  css = files.map((f) => readFileSync(join(assets, f), 'utf8')).join('\n')
  const chunks = readdirSync(assets)
    .filter((f) => f.endsWith('.js'))
    .map((f) => readFileSync(join(assets, f)))
  js = chunks.map((b) => b.toString('utf8')).join('\n')
  jsBytes = jsBytesOf(assets)
  if (process.env.CC_BUNDLE_RECORD) {
    writeBundleRecord(process.env.CC_BUNDLE_RECORD, { bytes: jsBytes, sha: process.env.GITHUB_SHA ?? null, declared: declarations.map((d: { name: string }) => d.name) })
  }
}, 120_000 * SLOW)

afterAll(() => {
  if (outDir && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true })
})

describe('the built CSS actually contains styles', () => {
  it.each(REQUIRED)('$needle — $why', ({ needle }) => {
    expect(css).toContain(needle)
  })

  it('is more than 8KB, well past the 4.19KB of default styles alone', () => {
    expect(css.length).toBeGreaterThan(8_000)
  })

  it('the palette is monochrome (R=G=B) outside the allowed exceptions, the bluish Dark greys among them', () => {
    const ALLOWED = new Set([
      '28282a', '2c2c2e', '3a3a3c', '48484a', '4a4a4c', '646467', '232325', '545456', 'f5f5f7', 'b0b0b5', '8e8e93', 'a1a1a6', '636366', 'd1d1d6',
      '30d158', '163322', 'ff9f97', '3a1d1b',
      '409cff', '0a84ff',
      'ff453a', 'ffd60a', 'bf5af2', '64d2ff', 'ff6961', '4ae070', 'ffe36b', 'da8fff', '8de1ff',
      'cc0000', '4e9a06', 'c4a000', '3465a4', '75507b', '06989a',
      'ef2929', '8ae234', 'fce94f', '729fcf', 'ad7fa8', '34e2e2',
      '2e3436', 'd3d7cf', '555753', 'eeeeec',
      'f7f7f8', 'e0e0e5', 'e7e7ea', 'f2f2f4', 'e3e3e6', 'd4d4d8', 'c6c6cb', '1d1d1f', '636368', '7c7c81', '848489', 'c9c9ce', 'aeaeb2',
      '0066d6', 'cfe3ff',
      '1a7f37', 'dafbe1', 'cf222e', 'ffebe9',
      '24292f', '116329', '4d2d00', '0969da', '8250df', '1b7c83', '6e7781',
      '57606a', 'a40e26', '633c01', '218bff', 'a475f9', '3192aa', '8c959f',
      '8af59a', '0a2e14', 'ff9a90', '3a0e0e',
      '0b5a1f', 'd1f5d8', 'a1001f', 'ffe1e1',
      '0550ae', '6639ba', '135e65', '3d444d', '82071e', '044f1e', '3b2300', '033d8b', '512a97', '0b4a4f', '424a53',
      'c42b1c',
    ])
    const hexes = [...css.matchAll(/#([0-9a-f]{6})\b/gi)].map((m) => m[1]!.toLowerCase())
    const chromatic = hexes.filter((h) => {
      const [r, g, b] = [h.slice(0, 2), h.slice(2, 4), h.slice(4, 6)]
      return !(r === g && g === b) && !ALLOWED.has(h)
    })
    expect([...new Set(chromatic)]).toEqual([])
  })
})

describe('our own classes are actually used', () => {
  const OURS = ['cc-chip', 'cc-mark', 'cc-panel']
  const uiSrc = join(ROOT, 'packages/ui/src')
  const src = readdirSync(uiSrc, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => readFileSync(join(uiSrc, f), 'utf8'))
    .filter((text) => text.includes('cc-'))
    .join('\n')

  it.each(OURS)('%s — is attached to a component', (name) => {
    expect(src, `${name} exists only in CSS and is not attached anywhere`).toContain(name)
  })
})

describe('themes reach every token', () => {
  it('THEME_TOKENS names exactly the colour, shadow and scrollbar tokens in @theme', async () => {
    const { THEME_TOKENS } = await import('../packages/protocol/src/theme.js')
    const css = readFileSync(join(ROOT, 'packages/ui/src/styles/index.css'), 'utf8')
    const block = css.slice(css.indexOf('@theme {'), css.indexOf('\n}\n', css.indexOf('@theme {')))
    const declared = [...block.matchAll(/^\s*(--(?:color|shadow|scrollbar)-[a-z0-9-]+):/gm)].map((m) => m[1])
    expect([...THEME_TOKENS.map((t) => t.cssVar)].sort()).toEqual([...declared].sort())
  })
})

describe('High contrast dark keeps the neutral terminal greys', () => {
  it('sets term-black, term-white, term-bright-black and term-bright-white in its own block', () => {
    const css = readFileSync(join(ROOT, 'packages/ui/src/styles/index.css'), 'utf8')
    const start = css.indexOf("[data-theme='hc-dark'] {")
    const block = css.slice(start, css.indexOf('\n}\n', start))
    const value = (name: string) => block.match(new RegExp(`--color-${name}:\\s*([^;]+);`))?.[1]
    expect({
      black: value('term-black'),
      white: value('term-white'),
      brightBlack: value('term-bright-black'),
      brightWhite: value('term-bright-white'),
    }).toEqual({ black: '#2e3436', white: '#d3d7cf', brightBlack: '#555753', brightWhite: '#eeeeec' })
  })
})

describe('the typography settings start from the stylesheet', () => {
  it('the fallback stacks and the Normal line heights are the ones @theme declares', async () => {
    const t = await import('../packages/ui/src/app/typography.js')
    const css = readFileSync(join(ROOT, 'packages/ui/src/styles/index.css'), 'utf8')
    const block = css.slice(css.indexOf('@theme {'), css.indexOf('\n}\n', css.indexOf('@theme {')))
    const value = (name: string) => block.match(new RegExp(`${name}:([^;]+);`))![1]!.replace(/\s+/g, ' ').trim()
    expect(value('--font-sans')).toBe(t.DEFAULT_SANS)
    expect(value('--font-mono')).toBe(t.DEFAULT_MONO)
    expect(Number(value('--leading-body'))).toBe(t.LEADING_BODY)
    expect(Number(value('--leading-code'))).toBe(t.LEADING_CODE)
  })
})

describe('bundle regression (no editor engine in the viewer)', () => {
  it('neither the JS nor the CSS chunks carry CodeMirror or Shiki', () => {
    expect(js).not.toMatch(/cm-editor|shiki/i)
    expect(css).not.toMatch(/cm-editor|shiki/i)
  })

  const HOST_ONLY_MARKERS: { file: string; text: string }[] = [
    { file: 'packages/protocol/src/client-frames.ts', text: '^[A-Za-z0-9_-]{22,128}$' },
    { file: 'packages/protocol/src/commands/methods/projects.params.ts', text: 'This attachment is too large' },
  ]
  it('holds none of the schemas only the host reads', () => {
    for (const { file, text } of HOST_ONLY_MARKERS) {
      expect(readFileSync(join(ROOT, file), 'utf8'), `${file} no longer holds its marker`).toContain(text)
      expect(js.includes(text), `the build holds "${text}" from ${file}: something imports the whole protocol (#1648)`).toBe(false)
    }
  })

  it('the app\'s total JS, lazy chunks included, stays within main\'s plus the allowance, and under the ceiling, unless declared', () => {
    const elsewhere = process.env.CC_BUNDLE_COMPARED_BY
    const base = process.env.CC_BUNDLE_BASE ? readBundleBase(process.env.CC_BUNDLE_BASE) : elsewhere ? { missing: `compared by the ${elsewhere} job` } : null
    const required = Boolean(process.env.CC_BUNDLE_BASE) || (Boolean(process.env.CI) && !elsewhere)
    const verdict = judgeBundle({ bytes: jsBytes, base, declarations, required })
    for (const note of verdict.notes) console.info(note)
    expect(verdict.problems, verdict.problems.join(' ')).toEqual([])
  })
})

describe('Tauri permissions', () => {
  const capability = JSON.parse(
    readFileSync(join(ROOT, 'apps/desktop/src-tauri/capabilities/default.json'), 'utf8'),
  ) as { permissions: string[] }

  const NATIVE_CALLS: { pattern: RegExp; permission: string; files: string[]; what: string }[] = [
    {
      pattern: /startDragging\(/,
      permission: 'core:window:allow-start-dragging',
      files: ['packages/platform/src/tauri/index.ts'],
      what: 'window dragging',
    },
    {
      pattern: /\bregister\(/,
      permission: 'global-shortcut:allow-register',
      files: ['apps/desktop/src/main.tsx'],
      what: 'registering the global shortcut',
    },
    {
      pattern: /isRegistered\(/,
      permission: 'global-shortcut:allow-is-registered',
      files: ['apps/desktop/src/main.tsx'],
      what: 'checking the global shortcut',
    },
  ]

  it.each(NATIVE_CALLS)('$what: if the code calls it, the permission exists too', ({ pattern, permission, files }) => {
    const used = files.some((f) => pattern.test(readFileSync(join(ROOT, f), 'utf8')))
    if (!used) return
    expect(capability.permissions).toContain(permission)
  })

  it('does not rely on a default bundle that turns nothing on', () => {
    expect(capability.permissions).not.toContain('global-shortcut:default')
  })

  it('the middle of the top bar agrees across the config, Rust and the screen', () => {
    const header = readFileSync(join(ROOT, 'packages/ui/src/app/App.tsx'), 'utf8')
    expect(header, 'could not find the top bar\'s h-header with the pixel under the window\'s edge line').toMatch(
      /className="box-content flex h-header shrink-0 items-center gap-\d+ border-b [^"]*\bpt-px\b/,
    )
    const height = /--spacing-header: (\d+)px;/.exec(readFileSync(join(ROOT, 'packages/ui/src/styles/index.css'), 'utf8'))
    expect(height, 'could not find --spacing-header in index.css').toBeTruthy()
    const middle = 1 + Number(height![1]) / 2
    const BUTTON = 12

    const conf = JSON.parse(
      readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    ) as { app: { windows: { trafficLightPosition?: { x: number; y: number } }[] } }
    const pos = conf.app.windows[0]!.trafficLightPosition
    expect(pos, 'with no trafficLightPosition, the first frame starts at the default spot').toBeTruthy()
    expect(pos!.y).toBe(middle - BUTTON / 2)

    const rust = readFileSync(join(ROOT, 'apps/desktop/src-tauri/src/traffic_lights.rs'), 'utf8')
    const h = /const HEADER_H: f64 = ([\d.]+);/.exec(rust)
    expect(h, 'could not find HEADER_H in traffic_lights.rs').toBeTruthy()
    expect(Number(h![1]) / 2).toBe(middle)

    const x = /const INSET_X: f64 = ([\d.]+);/.exec(rust)
    expect(Number(x![1]), 'if the config and Rust disagree on x, it jumps sideways on the first frame').toBe(pos!.x)
  })

  it('the desktop shell hands its build bar to App instead of laying it over the top bar', () => {
    const main = readFileSync(join(ROOT, 'apps/desktop/src/main.tsx'), 'utf8')
    const bar = readFileSync(join(ROOT, 'apps/desktop/src/build-bar.tsx'), 'utf8')
    expect(main, 'the build bar is not handed to App').toMatch(/<App platform=\{platform\} banner=\{buildBarNode\} \/>/)
    expect(main, 'the build bar is not the BuildBarView').toMatch(/<BuildBarView\b/)
    expect(bar, 'the build bar is not a ShellBanner').toMatch(/<ShellBanner testId="host-other-build"/)
    for (const [name, text] of [['main.tsx', main], ['build-bar.tsx', bar]] as const) {
      expect(text, `something in ${name} is fixed to the top edge`).not.toMatch(/\bfixed\b[^"]*\btop-0\b/)
    }
  })

  it('the webview does not intercept an OS drop (kills file attachments)', () => {
    const conf = JSON.parse(
      readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    ) as { app: { windows: { dragDropEnabled?: boolean }[] } }
    expect(conf.app.windows[0]!.dragDropEnabled).toBe(false)
  })
})

describe('Linux bundle configuration', () => {
  const base = JSON.parse(
    readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
  ) as { bundle: { targets: string[]; icon: string[] } }
  const linux = JSON.parse(
    readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.linux.conf.json'), 'utf8'),
  ) as { bundle: { targets: string[]; icon: string[] } }

  it('does not touch the Mac bundle', () => {
    expect(base.bundle.targets).toEqual(['app', 'dmg'])
  })

  it('builds a deb and an appimage', () => {
    expect(linux.bundle.targets).toEqual(['deb', 'appimage'])
  })

  it('every icon the config points at actually exists', () => {
    for (const icon of linux.bundle.icon) {
      expect(existsSync(join(ROOT, 'apps/desktop/src-tauri', icon)), `${icon} is missing`).toBe(true)
    }
  })

  it('the macOS DMG background exists on disk when configured', () => {
    const mac = JSON.parse(
      readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'),
    ) as { bundle: { macOS?: { dmg?: { background?: string } } } }
    const bg = mac.bundle.macOS?.dmg?.background
    expect(bg, 'bundle.macOS.dmg.background is not set').toBeTruthy()
    expect(existsSync(join(ROOT, 'apps/desktop/src-tauri', bg!)), `${bg} is missing`).toBe(true)
  })
})

describe('Windows bundle configuration', () => {
  const windows = JSON.parse(
    readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.windows.conf.json'), 'utf8'),
  ) as { bundle: { targets: string[]; icon: string[] } }

  it('builds an NSIS installer', () => {
    expect(windows.bundle.targets).toEqual(['nsis'])
  })

  it('names an .ico that exists', () => {
    const ico = windows.bundle.icon.find((icon) => icon.endsWith('.ico'))
    expect(ico, 'no .ico in bundle.icon').toBeDefined()
    for (const icon of windows.bundle.icon) {
      expect(existsSync(join(ROOT, 'apps/desktop/src-tauri', icon)), `${icon} is missing`).toBe(true)
    }
  })
})

describe('icon script', () => {
  it('never deletes an icon a platform config names', () => {
    const script = readFileSync(join(ROOT, 'scripts/render-icon.mts'), 'utf8')
    const list = /for \(const junk of \[([^\]]*)\]\)/.exec(script)
    expect(list, 'the junk list in render-icon.mts moved; update this test').not.toBeNull()
    const deleted = [...(list?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1])
    for (const conf of ['tauri.conf.json', 'tauri.linux.conf.json', 'tauri.windows.conf.json']) {
      const icons = (
        JSON.parse(readFileSync(join(ROOT, 'apps/desktop/src-tauri', conf), 'utf8')) as { bundle: { icon: string[] } }
      ).bundle.icon
      for (const icon of icons) {
        expect(deleted, `${conf} names ${icon}`).not.toContain(icon.replace(/^icons\//, ''))
      }
    }
  })
})

describe('borders are solid tokens', () => {
  it('no border, divider, ring or outline class puts an opacity on a colour token', () => {
    const found: string[] = []
    for (const dir of ['packages/ui/src', 'apps/desktop/src', 'apps/web/src']) {
      const src = join(ROOT, dir)
      if (!existsSync(src)) continue
      for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
        if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f)) continue
        const text = readFileSync(join(src, f), 'utf8')
        for (const m of text.matchAll(/\b(?:border|divide|ring|outline)(?:-[lrtbxyse])?-(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\[[^\]]+\])\/(?:\d+|\[[^\]]+\])/g)) found.push(dir + '/' + f + ': ' + m[0])
      }
    }
    expect(found).toEqual([])
  })
})

describe('the stylesheet holds what the window and WebKit need, which no look on screen asks for', () => {
  const source = readFileSync(join(ROOT, 'packages/ui/src/styles/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const bodies = (selector: string) =>
    [...source.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]!)

  it("clips textareas and vertical scrollers sideways: WebKit rounds a box's scrollWidth up 1px under a zoom, which shows a horizontal bar for nothing", () => {
    for (const selector of ['textarea', '.overflow-y-auto']) expect(bodies(selector).some((b) => /overflow-x:\s*hidden/.test(b)), selector).toBe(true)
  })

  it('selects no text on the window-move handle, where a selection would eat the drag, and lets what opts out of the drag be selected', () => {
    const handle = bodies('[data-tauri-drag-region]').join('\n')
    expect(handle).toMatch(/(?:^|\s)user-select:\s*none/)
    expect(handle).toMatch(/-webkit-user-select:\s*none/)
    expect(bodies('[data-tauri-drag-region] [data-no-drag]').join('\n')).toMatch(/(?:^|\s)user-select:\s*text/)
  })

  it('draws checkboxes itself, tick included, since WebKit draws native ones differently in a window that is not active', () => {
    expect(bodies("input[type='checkbox']").some((b) => /(?:^|\s)appearance:\s*none/.test(b))).toBe(true)
    expect(bodies("input[type='checkbox']:checked::after").some((b) => /border-right:\s*[\d.]+px solid/.test(b))).toBe(true)
  })

  it('leaves no final frame on an entrance that moves by transform: a transform left in place makes a containing block and changes what a backdrop-filter inside shows', () => {
    for (const selector of ['.cc-hang', '.cc-drop', '.cc-composer-rise']) {
      const rules = bodies(selector).join('\n')
      expect(rules, selector).toMatch(/animation:\s*cc-/)
      expect(rules, selector).not.toMatch(/\b(?:forwards|both)\b|animation-fill-mode/)
    }
  })
})
