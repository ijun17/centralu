import { expect, test, type Page } from '@playwright/test'
import { rootValue, setPrefs, writePage } from './pages.js'
import { textRows } from './text-rows.js'

const DEFAULT_SANS_START = `["']?Centralu Sans["']?,`
const DEFAULT_MONO_START = `["']?Centralu Code["']?,`

const computed = (page: Page, testId: string, prop: 'fontFamily' | 'lineHeight' | 'fontSize') =>
  page.getByTestId(testId).first().evaluate((el, p) => getComputedStyle(el)[p], prop)

const textPage = async (page: Page, css: string) => {
  await writePage(page, 'Text', `<style>:root { ${css} }</style>`)
  await setPrefs(page, { pages: ['Text'] })
}

async function openDemo(page: Page) {
  await page.goto('/?demo')
  await expect(page.getByTestId('chat-stream')).toBeVisible()
}

async function openTerminal(page: Page) {
  await page.getByTestId('evidence-tab-terminal').click()
  await page.getByTestId('terminal-add').click()
  const surface = page.getByTestId('terminal-stack').locator('[data-testid^="terminal-mock-term-"]').first()
  await expect(surface).toBeVisible()
  return surface.locator('.xterm-rows')
}

export function typographyTests() {
  test('the bundled fonts load from the app and lead the body and code stacks (#731)', async ({ page }) => {
    await openDemo(page)
    const loaded = await page.evaluate(async () => {
      await Promise.all([document.fonts.load('13px "Centralu Sans"'), document.fonts.load('12px "Centralu Code"', 'a한')])
      return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, ''))
    })
    expect(loaded).toEqual(expect.arrayContaining(['Centralu Sans', 'Centralu Code']))
    expect(await computed(page, 'markdown', 'fontFamily')).toMatch(new RegExp(`^${DEFAULT_SANS_START}`))
    const widths = await page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.font = '12px "Centralu Code"'
      return { latin: ctx.measureText('a').width, hangul: ctx.measureText('한').width }
    })
    expect(widths.hangul).toBeCloseTo(widths.latin * 2, 1)
  })

  test('slow fonts do not move the first layout: the conversation opens at its bottom (#731)', async ({ page }) => {
    await page.route(/\.woff2(\?|$)/, async (route) => {
      await new Promise((r) => setTimeout(r, 1200))
      await route.continue()
    })
    await openDemo(page)
    await page.evaluate(() => document.fonts.ready)
    const gap = () => page.getByTestId('chat-stream').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
    await expect.poll(gap).toBeLessThan(40)
    await page.waitForTimeout(500)
    expect(await gap()).toBeLessThan(40)
  })

  test('with no page on, our fonts and line heights show', async ({ page }) => {
    await openDemo(page)
    expect(await computed(page, 'markdown', 'fontFamily')).toMatch(new RegExp(`^${DEFAULT_SANS_START}`))
    expect(parseFloat(await computed(page, 'markdown', 'lineHeight'))).toBeCloseTo(21.45, 2)
  })

  test('a page sets the fonts, the line height and the size live, ours stay behind a font it names, and all survive a reload', async ({ page }) => {
    await openDemo(page)
    const rows = await openTerminal(page)
    expect(await rows.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(new RegExp(`^${DEFAULT_MONO_START}`))
    const shown = async () => {
      await expect.poll(() => computed(page, 'markdown', 'fontFamily')).toMatch(/^"?Inter"?, ["']?Centralu Sans["']?,.*Apple SD Gothic Neo/)
      expect(parseFloat(await computed(page, 'markdown', 'lineHeight'))).toBeCloseTo(26, 1)
      expect(await rootValue(page, '--font-mono')).toMatch(/^"Iosevka Term", ["']?Centralu Code["']?,/)
      expect(await page.evaluate(() => Number(getComputedStyle(document.documentElement).zoom))).toBeCloseTo(1.13)
    }
    await textPage(page, '--body-font: Inter; --code-font: "Iosevka Term"; --leading-body: 2; --text-zoom: 1.13')
    await shown()
    await expect.poll(() => rows.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?Iosevka Term"?,/)
    await page.reload()
    await expect(page.getByTestId('chat-stream')).toBeVisible()
    await shown()
    await setPrefs(page, { pages: [] })
    await expect.poll(() => computed(page, 'markdown', 'fontFamily')).toMatch(new RegExp(`^${DEFAULT_SANS_START}`))
    expect(await rootValue(page, '--text-zoom')).toBe('1')
  })

  test('a change in the lists reads no style of the root: the size is read again only when the look changes', async ({ page }) => {
    await openDemo(page)
    const reads = (act: string) =>
      page.evaluate(async (what) => {
        const real = window.getComputedStyle
        let count = 0
        window.getComputedStyle = (el, pseudo) => {
          if (el === document.documentElement) count++
          return real(el, pseudo)
        }
        const store = (window as any).__store
        for (let i = 0; i < 5; i++) {
          if (what === 'look') window.dispatchEvent(new CustomEvent('cc-themechange'))
          else store.setState({ sessions: Object.fromEntries(Object.entries(store.getState().sessions).map(([id, s]: [string, any]) => [id, { ...s, name: `${s.name}.` }])), sidebarWidth: store.getState().sidebarWidth + 1 })
          await new Promise((r) => requestAnimationFrame(() => setTimeout(r)))
        }
        window.getComputedStyle = real
        return count
      }, act)
    expect(await reads('look')).toBeGreaterThan(0)
    expect(await reads('lists')).toBe(0)
  })

  test('a value that cannot be used leaves the text readable: our font, size 1', async ({ page }) => {
    await openDemo(page)
    for (const css of ['--body-font: ; --text-zoom: large', '--body-font: foo(; --text-zoom: 110%', '--text-zoom: -2']) {
      await textPage(page, '--color-ink: #aaaaaa')
      await expect.poll(() => rootValue(page, '--color-ink')).toBe('#aaaaaa')
      await textPage(page, `--color-ink: #bbbbbb; ${css}`)
      await expect.poll(() => rootValue(page, '--color-ink')).toBe('#bbbbbb')
      expect(await computed(page, 'markdown', 'fontFamily'), css).toMatch(new RegExp(`^${DEFAULT_SANS_START}`))
      expect(await page.evaluate(() => Number(getComputedStyle(document.documentElement).zoom)), css).toBe(1)
      await expect(page.getByTestId('sidebar')).toBeVisible()
    }
  })

  for (const leading of [1.452, 1.848]) {
    test(`at line height ${leading}, a wrapped line still moves the caret before it recalls history (#38)`, async ({ page }) => {
      await page.goto('/?demo')
      await expect(page.getByTestId('chat-stream')).toBeVisible()
      await textPage(page, `--leading-body: ${leading}`)
      await expect.poll(() => rootValue(page, '--leading-body')).toBe(String(leading))
      const input = page.getByTestId('prompt-input')
      await input.fill('sent message')
      await input.press('Enter')
      await expect(input).toHaveValue('')

      const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ')
      await input.fill(long)
      const rows = await textRows(input)
      expect(rows).toBeGreaterThan(2)
      for (let i = 1; i < rows; i++) {
        const before = await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)
        await input.press('ArrowUp')
        await expect(input).toHaveValue(long)
        expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBeLessThan(before)
      }
      await input.press('ArrowUp')
      await expect(input).toHaveValue('sent message')
    })
  }
}
