import { expect, test, type Page } from '@playwright/test'
import { rootValue, setPrefs, writePage } from './pages.js'
import { tokenColor } from './tokens.js'
import { INK_ORDER, READING_SURFACES, THEME_PRESETS, contrast, urgencyBreaks, type Rgba } from '../../packages/ui/src/app/theme.js'

const DARK_FLOOR = '#1d1d1d'
const LINE_FLOOR = 1.1
const INK_FLOORS = [['--color-ink', 7], ['--color-ink-muted', 4.5], ['--color-ink-faint', 3]] as const
const LINE_GROUNDS = ['--color-surface-floor', '--color-surface-side', '--color-surface-raised'] as const

export const token = rootValue

async function openDemo(page: Page) {
  await page.goto('/?demo')
  await expect(page.getByTestId('chat-stream')).toBeVisible()
}

async function openAppearance(page: Page) {
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-appearance').click()
  await expect(page.getByTestId('settings-look')).toBeVisible()
}

async function pickTheme(page: Page, id: string) {
  await page.getByTestId('settings-theme-pick').selectOption(id)
}

async function prefsOf(page: Page): Promise<{ themeMode: string; themeDark: string; themeLight: string }> {
  return page.evaluate(() => {
    const { themeMode, themeDark, themeLight } = (window as any).__store.getState().prefs
    return { themeMode, themeDark, themeLight }
  })
}

const windowAppearance = (page: Page) => page.evaluate(() => (window as any).__mock.windowAppearance)

const writeTheme = (page: Page, name: string, base: 'dark' | 'light', css: string, title = name) =>
  writePage(page, name, `<title>${title}</title>\n<meta name="color-scheme" content="${base}">\n<style>:root { ${css} }</style>`)

async function presetColors(page: Page, names: readonly string[]): Promise<Record<string, Rgba>> {
  return page.evaluate((list) => {
    const probe = document.createElement('div')
    probe.style.display = 'none'
    document.body.appendChild(probe)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const out: Record<string, [number, number, number, number]> = {}
    for (const name of list) {
      probe.style.color = `var(${name})`
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = getComputedStyle(probe).color
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      out[name] = [r!, g!, b!, a! / 255]
    }
    probe.remove()
    return out
  }, names as string[])
}

export function presetTests() {
  const chromeBorders = (page: Page) => [
    [page.getByTestId('app-header'), 'border-bottom-color'],
    [page.getByTestId('sidebar'), 'border-right-color'],
    [page.getByTestId('pane-header'), 'border-bottom-color'],
    [page.getByTestId('evidence-panel'), 'border-left-color'],
    [page.getByTestId('evidence-project').locator('..'), 'border-bottom-color'],
  ] as const

  test('the window borders are the one colour line-chrome, and a theme file sets it', async ({ page }) => {
    await openDemo(page)
    await expect(page.getByTestId('evidence-panel')).toBeVisible()
    const chrome = await tokenColor(page, '--color-line-chrome')
    expect(chrome).not.toBe(await tokenColor(page, '--color-line'))
    for (const [el, prop] of chromeBorders(page)) await expect(el).toHaveCSS(prop, chrome)

    await writeTheme(page, 'mine', 'dark', '--color-line-chrome: #00aa00')
    await setPrefs(page, { themeDark: 'mine' })
    for (const [el, prop] of chromeBorders(page)) await expect(el).toHaveCSS(prop, 'rgb(0, 170, 0)')
  })

  test('Picking Light shows the Light preset, and the window and color-scheme follow', async ({ page }) => {
    await openDemo(page)
    await openAppearance(page)
    await pickTheme(page, 'light')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#fff')
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light')
    await expect.poll(() => windowAppearance(page)).toEqual({ scheme: 'light', background: 'rgb(255, 255, 255)' })
    expect(await page.getByTestId('session-view').evaluate((el) => getComputedStyle(el).getPropertyValue('--color-surface-floor').trim())).toBe('#fff')
    expect(await prefsOf(page)).toMatchObject({ themeMode: 'light', themeLight: 'light' })
  })

  test('the app does not follow the OS: a light OS leaves Dark, a stored System reads as Dark, and a picked light theme is held whatever the OS says', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await openDemo(page)
    expect(await token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
    expect(await page.evaluate(() => document.documentElement.dataset.themeBase)).toBe('dark')

    await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeMode: 'system', themeLight: 'hc-light' }))
    await expect.poll(() => windowAppearance(page)).toEqual({ scheme: 'dark', background: 'rgb(29, 29, 29)' })
    expect(await token(page, '--color-surface-floor')).toBe(DARK_FLOOR)

    await openAppearance(page)
    await expect(page.getByTestId('settings-theme-pick')).toHaveValue('dark')
    await pickTheme(page, 'hc-light')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#fff')
    expect(await token(page, '--color-line')).toBe('#767676')
    expect(await prefsOf(page)).toMatchObject({ themeMode: 'light', themeLight: 'hc-light' })

    await page.emulateMedia({ colorScheme: 'dark' })
    await page.evaluate(() => new Promise((r) => setTimeout(r, 200)))
    expect(await token(page, '--color-surface-floor')).toBe('#fff')
    expect(await windowAppearance(page)).toMatchObject({ scheme: 'light' })
  })

  test('Dark has the values Graphite had, Graphite is not in the list, and a saved Graphite shows Dark (#2335)', async ({ page }) => {
    await openDemo(page)
    expect(await token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
    expect(await token(page, '--color-surface-side')).toBe('#28282a')
    await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeMode: 'dark', themeDark: 'graphite' }))
    await openAppearance(page)
    const pick = page.getByTestId('settings-theme-pick')
    await expect(pick.locator('option[value="graphite"]')).toHaveCount(0)
    await expect(pick).toHaveValue('dark')
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
    expect(await token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
  })

  test('a theme file under the name of one of ours takes its place in the list, and gives it back when it goes (#2214)', async ({ page }) => {
    await openDemo(page)
    await writeTheme(page, 'dark', 'dark', '--color-surface-floor: #101820', 'My dark')
    await openAppearance(page)
    const option = page.getByTestId('settings-theme-pick').locator('option[value="dark"]')
    await expect(option).toHaveText('My dark')
    await expect(option).toHaveCount(1)
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#101820')
    await page.getByTestId('page-delete-dark').click()
    await expect(option).toHaveText('Dark')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
  })

  const showPreset = async (page: Page, preset: (typeof THEME_PRESETS)[number], names: readonly string[]) => {
    await openDemo(page)
    await page.evaluate(
      ([id, base]) => (window as any).__store.getState().setPrefs(base === 'dark' ? { themeMode: 'dark', themeDark: id } : { themeMode: 'light', themeLight: id }),
      [preset.id, preset.base],
    )
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(preset.id)
    return presetColors(page, names)
  }

  for (const preset of THEME_PRESETS) {
    test(`${preset.name} keeps the urgency order on every reading surface`, async ({ page }) => {
      const names = [...READING_SURFACES.map(([n]) => n), ...INK_ORDER.map(([n]) => n)]
      const colors = await showPreset(page, preset, names)
      expect(urgencyBreaks(colors)).toEqual([])
      for (const [surface] of READING_SURFACES) {
        for (const [ink, floor] of INK_FLOORS) expect(contrast(colors[ink]!, colors[surface]!), `${ink} on ${surface}`).toBeGreaterThanOrEqual(floor)
        if (preset.id.startsWith('hc-')) for (const [ink] of INK_ORDER) expect(contrast(colors[ink]!, colors[surface]!), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
    })

    test(`${preset.name} keeps white readable on a button that destroys, at rest and under the pointer, also where a theme file sets danger to white`, async ({ page }) => {
      const white: Rgba = [255, 255, 255, 1]
      const fills = ['--danger-fill', '--danger-fill-hover']
      const colors = await showPreset(page, preset, [...fills, ...READING_SURFACES.map(([n]) => n)])
      for (const fill of fills) expect(contrast(white, colors[fill]!), fill).toBeGreaterThanOrEqual(4.5)
      expect(colors[fills[0]!]).not.toEqual(colors[fills[1]!])
      if (preset.id.startsWith('hc-')) for (const [surface] of READING_SURFACES) expect(contrast(colors[fills[0]!]!, colors[surface]!), surface).toBeGreaterThanOrEqual(3)

      await writeTheme(page, 'pale', preset.base, '--color-danger: #ffffff; --color-danger-bg: #ffffff')
      await page.evaluate(
        (base) => (window as any).__store.getState().setPrefs(base === 'dark' ? { themeDark: 'pale' } : { themeLight: 'pale' }),
        preset.base,
      )
      await expect.poll(() => token(page, '--color-danger')).toBe('#ffffff')
      expect(contrast(white, (await presetColors(page, fills))['--danger-fill']!)).toBeGreaterThanOrEqual(4.5)
      await page.locator('[data-testid^="project-menu-"]').first().click()
      await page.locator('[data-testid^="delete-project-"]').click()
      await expect(page.getByTestId('delete-project-confirm')).toHaveCSS('color', 'rgb(255, 255, 255)')
      await expect(page.getByTestId('delete-project-confirm')).toHaveCSS('background-color', await tokenColor(page, '--danger-fill'))
    })

    test(`${preset.name} meets the line rule on the floor, the sidebar and a raised surface`, async ({ page }) => {
      const edges = ['--color-line', '--color-line-chrome', '--color-line-strong'] as const
      const frames = ['--color-line-panel', '--color-line-answering', '--color-line-bubble-mine'] as const
      const colors = await showPreset(page, preset, [...LINE_GROUNDS, ...edges, ...frames])
      for (const surface of LINE_GROUNDS) {
        const [line, side, strong] = edges.map((n) => contrast(colors[n]!, colors[surface]!)) as [number, number, number]
        expect.soft(line, `line on ${surface}`).toBeGreaterThanOrEqual(LINE_FLOOR)
        expect.soft(side, `line-chrome over line on ${surface}`).toBeGreaterThan(line)
        expect.soft(strong, `line-strong over line-chrome on ${surface}`).toBeGreaterThan(side)
        if (preset.id.startsWith('hc-')) for (const n of [...edges, ...frames]) expect.soft(contrast(colors[n]!, colors[surface]!), `${n} on ${surface}`).toBeGreaterThanOrEqual(3)
      }
    })
  }
}

export function themeTests() {
  test('a theme file shows at once when it is saved, a half-written one as far as it goes', async ({ page }) => {
    await openDemo(page)
    await writeTheme(page, 'mine', 'dark', '--color-surface-floor: #101820')
    await setPrefs(page, { themeDark: 'mine' })
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#101820')
    await writeTheme(page, 'mine', 'dark', '--color-surface-floor: #182030; --color-ink: #dddddd')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#182030')
    expect(await token(page, '--color-ink')).toBe('#dddddd')
    await writePage(page, 'mine', '<meta name="color-scheme" content="dark"><style>:root { --color-surface-floor: #223344; --color-i')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#223344')
    expect(await token(page, '--color-ink')).toBe('#f5f5f7')
  })

  test('the theme and its file survive a reload, and the last look is there before the app has asked for anything', async ({ page }) => {
    await openDemo(page)
    await writeTheme(page, 'mine', 'dark', '--color-surface-floor: #101820')
    await setPrefs(page, { themeDark: 'mine' })
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#101820')
    const cached = await page.evaluate(() => JSON.parse(localStorage.getItem('cc-theme') ?? 'null'))
    expect(cached).toMatchObject({ base: 'dark', preset: 'dark', floor: 'rgb(16, 24, 32)' })
    await page.addInitScript(() => {
      const wait = () => (document.getElementById('root')?.childElementCount ? ((window as any).__floorAtStart = getComputedStyle(document.documentElement).getPropertyValue('--color-surface-floor').trim()) : requestAnimationFrame(wait))
      wait()
    })
    await page.reload()
    await expect(page.getByTestId('chat-stream')).toBeVisible()
    expect(await page.evaluate(() => (window as any).__floorAtStart)).toBe('#101820')
    expect(await token(page, '--color-surface-floor')).toBe('#101820')
  })

  test('a light theme file picked in Settings sets the light side and tells the window; picking Dark again takes it back, whatever the OS says', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await openDemo(page)
    await writeTheme(page, 'paper', 'light', '--color-surface-floor: #fafafa; --color-ink: #1a1a1a', 'Paper')
    await openAppearance(page)
    expect(await token(page, '--color-surface-floor')).toBe(DARK_FLOOR)

    await pickTheme(page, 'paper')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#fafafa')
    expect(await page.evaluate(() => document.documentElement.dataset.themeBase)).toBe('light')
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light')
    expect(await prefsOf(page)).toMatchObject({ themeMode: 'light', themeLight: 'paper' })
    await expect.poll(() => windowAppearance(page)).toEqual({ scheme: 'light', background: 'rgb(250, 250, 250)' })

    await pickTheme(page, 'dark')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
    await expect.poll(() => windowAppearance(page)).toEqual({ scheme: 'dark', background: 'rgb(29, 29, 29)' })
    expect(await prefsOf(page)).toMatchObject({ themeMode: 'dark', themeDark: 'dark', themeLight: 'paper' })
  })

  test('there is no accent: Settings offers none, and one an older build stored colours neither focus nor selection', async ({ page }) => {
    await openDemo(page)
    const focus = await token(page, '--color-focus')
    const selection = await token(page, '--color-selection')
    await setPrefs(page, { accent: '#6ea8fe' })
    await openAppearance(page)
    await expect(page.getByTestId('settings-accent-toggle')).toHaveCount(0)
    expect(await token(page, '--color-focus')).toBe(focus)
    expect(await token(page, '--color-selection')).toBe(selection)
  })
}

export function pageTests() {
  test('a page changes parts by their names over our own styles, stands after the theme and stays when the theme changes', async ({ page }) => {
    await openDemo(page)
    await writeTheme(page, 'mine', 'dark', '--color-ink: #aaaaaa')
    await writePage(page, 'Big names', '<style>:root { --color-ink: #bbbbbb }\nsession-name { font-size: 20px }</style>')
    await setPrefs(page, { themeDark: 'mine', pages: ['Big names'] })
    await expect.poll(() => token(page, '--color-ink')).toBe('#bbbbbb')
    await expect(page.locator('session-name').first()).toHaveCSS('font-size', '20px')
    await openAppearance(page)
    await expect(page.getByTestId('settings-page-pick')).toHaveValue('Big names')
    await pickTheme(page, 'light')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#fff')
    await expect(page.locator('session-name').first()).toHaveCSS('font-size', '20px')
    await page.getByTestId('settings-page-pick').selectOption('')
    await expect(page.locator('session-name').first()).not.toHaveCSS('font-size', '20px')
  })

  test('without a file Settings says how to get one; with one it opens and deletes it, and what was on goes back to ours', async ({ page }) => {
    await openDemo(page)
    await openAppearance(page)
    await expect(page.getByTestId('settings-look')).toContainText('tell the Assistant what you want to look different')
    await writePage(page, 'Big names', '<style>session-name { font-size: 20px }</style>')
    await expect(page.getByTestId('settings-look')).not.toContainText('tell the Assistant what you want to look different')
    await page.getByTestId('settings-page-pick').selectOption('Big names')
    await expect(page.locator('session-name').first()).toHaveCSS('font-size', '20px')
    await page.getByTestId('page-delete-Big names').click()
    await expect(page.getByTestId('page-file-Big names')).toHaveCount(0)
    await expect(page.getByTestId('settings-page-pick')).toHaveValue('')
    await expect(page.locator('session-name').first()).not.toHaveCSS('font-size', '20px')
  })

  test('names what does nothing with its line, and nothing that works', async ({ page }) => {
    await openDemo(page)
    const works = [
      '<title>Works</title>',
      '<style>',
      '@import url("nothing.css") layer(x);',
      '@font-face { font-family: Mine; src: local("Arial"); unicode-range: U+0-7F }',
      '@media (min-width: 10px) { session-row[state=waiting]:hover > session-name::after { content: "a; b { c" } }',
      '@keyframes turn { 50% { rotate: 1turn } }',
      'side-bar { --mine: 1px; padding: var(--mine); &:hover { color: red } > * { margin: 0 !important } }',
      ':root { --text-zoom: 1.1; --body-font: "My Font", Inter; --leading-body: 1.8; --color-ink: color-mix(in srgb, red, blue); --shadow-modal: none }',
      'button[aria-pressed="true"], session-row:not([aria-current]), html[data-theme-base=light] session-row, svg [stroke-width="2"] { color: red }',
      '<!-- @view-transition { navigation: auto } -->',
      'chat-list :is(user-message, agent-message[part]) { background: url(data:image/png;base64,AA==) }',
      '</style>',
    ]
    const odd = [
      '<div>x</div><script>var a = "{"</script>',
      '<style>',
      'key-cap { color: red }',
      'session-row[nme=a] { colr: red; color: redd }',
      ':root { --text-zoom: large; --color-ink: blue-ish; --body-font: 3px }',
      'a:::b { color: red }',
      ':root { --color-surface-flor: red; --text-size: 2 }',
      '> session-name { color: red }',
      'session-row { color: red };',
      'session-name { color: red }',
      '</style>',
    ]
    await writePage(page, 'works', works.join('\n'))
    await writePage(page, 'odd', odd.join('\n'))
    await writePage(page, 'bare', 'session-name { color: red }')
    const says = (name: string) =>
      page.evaluate(async (n) => {
        const { __store: store, __mock: mock } = window as any
        await store.getState().answerPageQuestion(n, n)
        return mock.pageFiles.answers.at(-1).says as string[]
      }, name)
    expect(await says('works')).toEqual(['Line 3: @import is left out.'])
    expect(await says('odd')).toEqual([
      'Line 1: <div> is left out. This Centralu reads only <style>.',
      'Line 1: <script> is left out. A page holds no code in this Centralu.',
      'Line 3: key-cap is not a name of this Centralu, so it does nothing.',
      'Line 4: session-row has no nme. It has: session, name, project, agent, state, level, folded, selected, starred.',
      'Line 4: this window cannot use "colr: red".',
      'Line 4: this window cannot use "color: redd".',
      'Line 5: this window cannot use "--text-zoom: large".',
      'Line 5: this window cannot use "--color-ink: blue-ish".',
      'Line 5: this window cannot use "--body-font: 3px".',
      'Line 6: the selector "a:::b" cannot be read, so the rule does nothing.',
      'Line 7: --color-surface-flor is not a name of this Centralu, so it does nothing.',
      'Line 7: --text-size is not a name of this Centralu, so it does nothing.',
      'Line 8: the selector "> session-name" cannot be read, so the rule does nothing.',
      'Line 9: ";" stands outside of a rule, so the browser leaves it out, and the rule after it too.',
    ])
    expect(await says('bare')).toEqual(['There is no <style> in it, or it is larger than 256 KB, so it does nothing.'])
    await openAppearance(page)
    await expect(page.getByTestId('page-file-odd')).toContainText('Line 3: key-cap is not a name of this Centralu, so it does nothing.')
  })

  test('a value that cannot be used leaves ours, on every theme and inside other rules', async ({ page }) => {
    await openDemo(page)
    const ours = { dark: await token(page, '--color-ink'), light: '' }
    await setPrefs(page, { themeMode: 'light' })
    await expect.poll(() => token(page, '--color-ink')).not.toBe(ours.dark)
    ours.light = await token(page, '--color-ink')
    await writePage(page, 'odd', '<style>html { --color-ink: #12; --color-surface-floor: reddish; --color-danger: rgb(1, 2, 3) } @media all { :root { --color-ink: nope } }</style>')
    await setPrefs(page, { pages: ['odd'] })
    for (const side of ['light', 'dark'] as const) {
      await setPrefs(page, { themeMode: side })
      await expect.poll(() => token(page, '--color-ink')).toBe(ours[side])
      expect(await token(page, '--color-danger')).toBe('rgb(1, 2, 3)')
    }
  })

  test('a page loads nothing and runs nothing: what is not a style never reaches the document', async ({ page }) => {
    await openDemo(page)
    const asked: string[] = []
    page.on('request', (r) => asked.push(r.url()))
    await writePage(page, 'odd', '<script>window.__ran = 1</script><img src="https://elsewhere.example/a.png" onerror="window.__ran = 2"><link rel="stylesheet" href="https://elsewhere.example/a.css"><style>@import "https://elsewhere.example/b.css"; session-name { font-size: 20px }</style>')
    await setPrefs(page, { pages: ['odd'] })
    await expect(page.locator('session-name').first()).toHaveCSS('font-size', '20px')
    expect(asked.filter((url) => url.includes('elsewhere'))).toEqual([])
    expect(await page.evaluate(() => (window as any).__ran)).toBeUndefined()
  })
}
