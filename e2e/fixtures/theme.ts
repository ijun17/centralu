import { expect, test, type Page } from '@playwright/test'
import { tokenColor } from './tokens.js'
import { INK_ORDER, READING_SURFACES, THEME_PRESETS, contrast, urgencyBreaks, type Rgba } from '../../packages/ui/src/app/theme.js'

type Mock = {
  themeFiles: Map<string, string>
  writeThemeFile(id: string, text: string): void
  themeImportSources: Map<string, string>
  nextPickedFile: string | null
  revealedThemes: string[]
  windowAppearance: { scheme: 'dark' | 'light' | null; background: string } | null
}

const DARK_FLOOR = '#1d1d1d'
const LINE_FLOOR = 1.1
const INK_FLOORS = [['--color-ink', 7], ['--color-ink-muted', 4.5], ['--color-ink-faint', 3]] as const
const LINE_GROUNDS = ['--color-surface-floor', '--color-surface-side', '--color-surface-raised'] as const

export async function token(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name)
}

async function openDemo(page: Page) {
  await page.goto('/?demo')
  await expect(page.getByTestId('chat-stream')).toBeVisible()
}

async function openAppearance(page: Page) {
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-appearance').click()
  await expect(page.getByTestId('settings-theme')).toBeVisible()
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

async function writeFile(page: Page, id: string, file: unknown) {
  await page.evaluate(
    ([i, text]) => (window as never as { __mock: Mock }).__mock.writeThemeFile(i!, text!),
    [id, typeof file === 'string' ? file : JSON.stringify(file)],
  )
}

async function fileText(page: Page, id: string): Promise<string | undefined> {
  return page.evaluate((i) => (window as never as { __mock: Mock }).__mock.themeFiles.get(i), id)
}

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
    [page.getByTestId('session-name').locator('..'), 'border-bottom-color'],
    [page.getByTestId('evidence-panel'), 'border-left-color'],
    [page.getByTestId('evidence-project').locator('..'), 'border-bottom-color'],
  ] as const

  test('the window borders are the one colour line-chrome, and a theme file without it gets its own line (#2207)', async ({ page }) => {
    await openDemo(page)
    await expect(page.getByTestId('evidence-panel')).toBeVisible()
    const chrome = await tokenColor(page, '--color-line-chrome')
    expect(chrome).not.toBe(await tokenColor(page, '--color-line'))
    for (const [el, prop] of chromeBorders(page)) await expect(el).toHaveCSS(prop, chrome)

    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: { line: '#aa0000' } })
    await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeMode: 'dark', themeDark: 'mine' }))
    await expect.poll(() => token(page, '--color-line')).toBe('#aa0000')
    for (const [el, prop] of chromeBorders(page)) await expect(el).toHaveCSS(prop, 'rgb(170, 0, 0)')

    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: { line: '#aa0000', 'line-chrome': '#00aa00' } })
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

  test('a custom theme named like a preset gets its own id; both are in the picker, and each applies its own tokens (#2214)', async ({ page }) => {
    await openDemo(page)
    const saved = await page.evaluate(() =>
      (window as any).__store.getState().platform.themes.save({ id: null, content: { name: 'Dark', base: 'dark', tokens: { 'surface-floor': '#223344' } } }),
    )
    expect(saved.id).toBe('dark-2')
    await openAppearance(page)
    const pick = page.getByTestId('settings-theme-pick')
    await expect(pick.locator('option[value="dark"]')).toHaveText('Dark')
    await expect(pick.locator('option[value="dark-2"]')).toHaveText('Dark')

    await pickTheme(page, 'dark')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
    await pickTheme(page, 'dark-2')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#223344')
    expect(await prefsOf(page)).toMatchObject({ themeDark: 'dark-2' })
    await pickTheme(page, 'dark')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
  })

  test('a theme file stored under a preset id before then keeps working, listed once as the custom theme it is (#2214)', async ({ page }) => {
    await openDemo(page)
    await writeFile(page, 'dark', { name: 'My dark', base: 'dark', tokens: { 'surface-floor': '#101820' } })
    await openAppearance(page)
    const pick = page.getByTestId('settings-theme-pick')
    await expect(pick.locator('option[value="dark"]')).toHaveText('My dark')
    await expect(pick.locator('option[value="dark"]')).toHaveCount(1)
    await pickTheme(page, 'dark')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#101820')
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

    test(`${preset.name} keeps white readable on a button that destroys, at rest and under the pointer, whatever a theme file sets`, async ({ page }) => {
      const white: Rgba = [255, 255, 255, 1]
      const fills = ['--danger-fill', '--danger-fill-hover']
      const colors = await showPreset(page, preset, [...fills, ...READING_SURFACES.map(([n]) => n)])
      for (const fill of fills) expect(contrast(white, colors[fill]!), fill).toBeGreaterThanOrEqual(4.5)
      expect(colors[fills[0]!]).not.toEqual(colors[fills[1]!])
      if (preset.id.startsWith('hc-')) for (const [surface] of READING_SURFACES) expect(contrast(colors[fills[0]!]!, colors[surface]!), surface).toBeGreaterThanOrEqual(3)

      await writeFile(page, 'pale', { name: 'Pale', base: preset.base, tokens: { danger: '#ffffff', 'danger-bg': '#ffffff', 'danger-fill': '#ffffff' } })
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
  test('Customise copies the showing theme into a file, and editing a token there changes the page live and writes the file', async ({ page }) => {
    await openDemo(page)
    await openAppearance(page)
    expect(await token(page, '--color-surface-floor')).toBe(DARK_FLOOR)

    await page.getByTestId('settings-theme-duplicate').click()
    const row = page.getByTestId('theme-file-dark-copy')
    await expect(row).toBeVisible()
    const written = JSON.parse((await fileText(page, 'dark-copy'))!)
    expect(written).toMatchObject({ $schema: './theme.schema.json', name: 'Dark copy', base: 'dark' })
    expect(written.tokens['surface-floor']).toBe(DARK_FLOOR)
    await expect(page.getByTestId('settings-theme-pick')).toHaveValue('dark-copy')

    const field = page.getByTestId('theme-token-surface-floor')
    await field.fill('#202830')
    await field.press('Enter')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#202830')
    expect(JSON.parse((await fileText(page, 'dark-copy'))!).tokens['surface-floor']).toBe('#202830')

    await field.fill('not a colour')
    await field.press('Enter')
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(JSON.parse((await fileText(page, 'dark-copy'))!).tokens['surface-floor']).toBe('#202830')
  })

  test('a swatch shows the color of its field however it is written, and the preset where the field is empty', async ({ page }) => {
    await openDemo(page)
    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: { 'surface-side': '#fff', 'surface-raised': 'rebeccapurple', 'surface-selected': 'var(--color-surface-raised)', ink: 'rgb(16 32 48 / 50%)' } })
    await openAppearance(page)
    await page.getByTestId('theme-edit-mine').click()
    const swatch = (key: string) => page.getByTestId(`theme-swatch-${key}`)
    await expect(swatch('surface-side')).toHaveValue('#ffffff')
    await expect(swatch('surface-raised')).toHaveValue('#663399')
    await expect(swatch('surface-selected')).toHaveValue('#663399')
    await expect(swatch('ink')).toHaveValue('#102030')
    await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeDark: 'mine' }))
    const floor = page.getByTestId('theme-token-surface-floor')
    await floor.fill('red')
    await floor.press('Enter')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('red')
    await expect(swatch('surface-floor')).toHaveValue('#ff0000')
    await floor.fill('')
    await expect(swatch('surface-floor')).toHaveValue(DARK_FLOOR)
  })

  test("a theme file is judged and shown by its own side's preset, whichever theme the page has", async ({ page }) => {
    await openDemo(page)
    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: { 'surface-side': '#202020' } })
    await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeMode: 'light' }))
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')
    await openAppearance(page)
    await expect(page.getByTestId('theme-file-mine')).toBeVisible()
    await expect(page.getByTestId('theme-urgency-mine')).toHaveCount(0)
    await page.getByTestId('theme-edit-mine').click()
    await expect(page.getByTestId('theme-swatch-surface-floor')).toHaveValue(DARK_FLOOR)
  })

  test('a theme renamed by hand while its editor is open keeps the new name when the name field is left', async ({ page }) => {
    await openDemo(page)
    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: {} })
    await openAppearance(page)
    await page.getByTestId('theme-edit-mine').click()
    const name = page.getByTestId('theme-name-mine')
    await expect(name).toHaveValue('Mine')

    await writeFile(page, 'mine', { name: 'Renamed', base: 'dark', tokens: {} })
    await expect(name).toHaveValue('Renamed')
    await name.click()
    await name.press('Tab')
    await page.evaluate(() => new Promise((r) => setTimeout(r, 100)))
    expect(JSON.parse((await fileText(page, 'mine'))!).name).toBe('Renamed')
  })

  test('a theme file edited by hand updates the page live; a broken save keeps the last good theme and says why', async ({ page }) => {
    await openDemo(page)
    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: { 'surface-floor': '#101820' } })
    await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeDark: 'mine' }))
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#101820')

    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: { 'surface-floor': '#182030', ink: '#dddddd' } })
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#182030')
    expect(await token(page, '--color-ink')).toBe('#dddddd')

    await writeFile(page, 'mine', '{ "name": "Mine", "base": "dark", "tokens": { "surface-floor": ')
    await openAppearance(page)
    await expect(page.getByTestId('theme-problems-mine')).toContainText('cannot be read as a theme')
    await expect(page.getByTestId('theme-problems-mine')).toContainText('Not valid JSON')
    expect(await token(page, '--color-surface-floor')).toBe('#182030')

    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', sparkle: 1, tokens: { 'surface-floor': '#223344', glitter: '#fff', ink: 'blue-ish' } })
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#223344')
    const problems = page.getByTestId('theme-problems-mine')
    await expect(problems).toContainText('Unknown key "sparkle" is ignored.')
    await expect(problems).toContainText('Unknown token "glitter" is ignored.')
    await expect(problems).toContainText('"blue-ish" is not a usable value for ink')
    expect(await token(page, '--color-ink')).toBe('#f5f5f7')
  })

  test('the theme choice and the file survive a reload, and the last theme is cached for the first frame', async ({ page }) => {
    await openDemo(page)
    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: { 'surface-floor': '#101820' } })
    await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeDark: 'mine' }))
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#101820')
    const cached = await page.evaluate(() => JSON.parse(localStorage.getItem('cc-theme') ?? 'null'))
    expect(cached.dark.tokens['--color-surface-floor']).toBe('#101820')

    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        ;(window as any).__floorAtStart = document.documentElement.style.getPropertyValue('--color-surface-floor')
      })
    })
    await page.reload()
    await expect(page.getByTestId('chat-stream')).toBeVisible()
    expect(await page.evaluate(() => (window as any).__floorAtStart)).toBe('#101820')
    expect(await token(page, '--color-surface-floor')).toBe('#101820')
  })

  test('a custom theme whose file is broken when the window starts keeps its floor instead of falling to Dark', async ({ page }) => {
    await openDemo(page)
    await writeFile(page, 'mine', { name: 'Mine', base: 'dark', tokens: { 'surface-floor': '#101820' } })
    await page.evaluate(() => (window as any).__store.getState().setPrefs({ themeDark: 'mine' }))
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#101820')
    await writeFile(page, 'mine', '{ "name": "Mine", "base": "dark", "tokens": { "surface-floor": ')
    await page.reload()
    await expect(page.getByTestId('chat-stream')).toBeVisible()
    expect(await token(page, '--color-surface-floor')).toBe('#101820')
    const cached = await page.evaluate(() => JSON.parse(localStorage.getItem('cc-theme') ?? 'null'))
    expect(cached.dark).toMatchObject({ id: 'mine', tokens: { '--color-surface-floor': '#101820' } })
  })

  test('a light theme file picked in Settings sets the light side and tells the window; picking Dark again takes it back, whatever the OS says', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await openDemo(page)
    await writeFile(page, 'paper', { name: 'Paper', base: 'light', tokens: { 'surface-floor': '#fafafa', ink: '#1a1a1a' } })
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
    await openAppearance(page)
    await expect(page.getByTestId('settings-accent-toggle')).toHaveCount(0)
    const focus = await token(page, '--color-focus')
    const selection = await token(page, '--color-selection')
    await page.evaluate(() => (window as any).__store.getState().setPrefs({ accent: '#6ea8fe' }))
    await pickTheme(page, 'light')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#fff')
    await pickTheme(page, 'dark')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
    expect(await token(page, '--color-focus')).toBe(focus)
    expect(await token(page, '--color-selection')).toBe(selection)
  })

  test('Import copies a theme file in, and Show in Finder reveals one', async ({ page }) => {
    await openDemo(page)
    await page.evaluate(() => {
      const mock = (window as any).__mock as Mock
      mock.themeImportSources.set('/elsewhere/sunset.json', JSON.stringify({ name: 'Sunset', base: 'dark', tokens: { 'surface-floor': '#201010' } }))
      mock.nextPickedFile = '/elsewhere/sunset.json'
    })
    await openAppearance(page)
    await page.getByTestId('settings-theme-import').click()
    await expect(page.getByTestId('theme-file-sunset')).toBeVisible()
    expect(JSON.parse((await fileText(page, 'sunset'))!).tokens['surface-floor']).toBe('#201010')
    await pickTheme(page, 'sunset')
    await expect.poll(() => token(page, '--color-surface-floor')).toBe('#201010')

    await page.getByTestId('theme-reveal-sunset').click()
    await expect.poll(() => page.evaluate(() => (window as any).__mock.revealedThemes)).toEqual(['sunset'])

    await page.getByTestId('theme-delete-sunset').click()
    await expect(page.getByTestId('theme-file-sunset')).toHaveCount(0)
    await expect.poll(() => token(page, '--color-surface-floor')).toBe(DARK_FLOOR)
    await expect(page.getByTestId('settings-theme-pick')).toHaveValue('dark')
  })

  test('a theme that breaks the urgency order is flagged next to it', async ({ page }) => {
    await openDemo(page)
    await writeFile(page, 'flat', { name: 'Flat', base: 'dark', tokens: { 'ink-faint': '#ffffff' } })
    await openAppearance(page)
    const warning = page.getByTestId('theme-urgency-flat')
    await expect(warning).toContainText('The urgency order breaks')
    await expect(warning).toContainText('On the floor, background information stands out as much as secondary or more.')

    await writeFile(page, 'flat', { name: 'Flat', base: 'dark', tokens: { 'ink-faint': '#707070' } })
    await expect(warning).toHaveCount(0)
  })
}
