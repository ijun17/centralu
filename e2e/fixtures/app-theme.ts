import { inflateSync } from 'node:zlib'
import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { THEME_PRESETS } from '../../packages/ui/src/app/theme.js'
import { appScreenHtml, fixtureViewHtml, startFixtureHost, type FixtureHost } from './app-views.js'

const TEMPLATE = new URL('../../packages/agent-host/app-template/', import.meta.url)
const BOARD = new URL('../../.centralu/apps/project-board/', import.meta.url)

const DARK = { floor: '#1d1d1d', ink: 'rgb(245, 245, 247)', signal: 'rgb(255, 255, 255)', danger: 'rgb(255, 159, 151)', thumb: 'rgb(72, 72, 74)' }
const LIGHT = { floor: '#ffffff', ink: 'rgb(29, 29, 31)', signal: 'rgb(0, 0, 0)', danger: 'rgb(207, 34, 46)', thumb: 'rgb(201, 201, 206)' }

const BOARD_STATE = {
  ok: true,
  project: { title: 'Centralu', url: 'https://example.test/project', number: 1, owner: 'someone' },
  fetchedAt: '2026-10-05T09:00:00Z',
  options: { area: ['ui'], priority: ['High'] },
  columns: ['Needs decision', 'In progress', 'Done'],
  decisionStatus: 'Needs decision',
  items: Array.from({ length: 14 }, (_, i) => ({
    itemId: `item-${i}`,
    status: 'Needs decision',
    priority: 'High',
    area: 'ui',
    number: i + 1,
    title: `Item ${i + 1}`,
    url: `https://example.test/issues/${i + 1}`,
    type: 'issue',
    draft: false,
    repository: 'someone/centralu',
  })),
}

let fx: FixtureHost

async function showTheme(page: Page, side: 'dark' | 'light') {
  await page.evaluate((s) => {
    const root = document.documentElement
    root.dataset.theme = s
    root.dataset.themeBase = s
    window.dispatchEvent(new CustomEvent('cc-themechange'))
  }, side)
}

async function mount(page: Page, appId: string, uri: string) {
  const instanceId = fx.open({ projectId: null, appId }, uri)
  await page.evaluate((p) => (window as any).__appFrame.mount('a', p), { appId, projectId: null, instanceId })
  await expect(page.getByTestId('frame-a').getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
}

function view(page: Page): FrameLocator {
  return page.getByTestId('frame-a').getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()
}

async function entries(v: FrameLocator, k: string): Promise<any[]> {
  return v.locator(`li[data-k="${k}"]`).evaluateAll((lis, key) => lis.map((li) => JSON.parse(li.textContent!.slice(key.length + 1))), k)
}

const thumb = (v: FrameLocator, selector: string) => v.locator(selector).first().evaluate((el) => getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundColor)
const colorOf = (v: FrameLocator, selector: string) => v.locator(selector).first().evaluate((el) => getComputedStyle(el).color)
const schemeOf = (v: FrameLocator) => v.locator('html').evaluate((el) => getComputedStyle(el).colorScheme)

async function pixel(page: Page, x: number, y: number): Promise<[number, number, number]> {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } })
  const idat: Buffer[] = []
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at)
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len))
    at += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  return [raw[1]!, raw[2]!, raw[3]!]
}

async function insideAndOutside(page: Page) {
  const box = (await page.getByTestId('frame-a').getByTestId('app-frame-iframe').boundingBox())!
  const y = Math.round(box.y + box.height / 2)
  return { inside: await pixel(page, Math.round(box.x + box.width - 12), y), outside: await pixel(page, Math.round(box.x - 4), y) }
}

const BOARD_SPREAD = {
  ...BOARD_STATE,
  columns: ['Needs decision', 'In progress', 'In review', 'On hold', 'Done'],
  items: ['Needs decision', 'In progress', 'In review', 'On hold', 'Done'].flatMap((status, c) =>
    [0, 1].map((n) => ({
      ...BOARD_STATE.items[0]!,
      itemId: `spread-${c}-${n}`,
      status,
      number: 100 + c * 10 + n,
      title: `A longer item title in ${status} that has to wrap inside a narrow panel ${n}`,
    })),
  ),
}

async function showPreset(page: Page, preset: string, side: 'dark' | 'light') {
  await page.evaluate(
    ([p, s]) => {
      const root = document.documentElement
      root.dataset.theme = p
      root.dataset.themeBase = s
      window.dispatchEvent(new CustomEvent('cc-themechange'))
    },
    [preset, side],
  )
}

async function showBoard(page: Page, state: unknown = BOARD_STATE) {
  await page.evaluate((st) => {
    ;(window as any).__mock.appToolHandler = async () => ({ content: [{ type: 'text', text: 'board' }], structuredContent: st })
  }, state)
  await mount(page, 'project-board', 'ui://project-board/index.html')
}

async function hostValues(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement('div')
    document.body.appendChild(probe)
    const color = (token: string) => ((probe.style.color = `var(${token})`), getComputedStyle(probe).color)
    const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    const out = {
      ink: color('--color-ink'),
      muted: color('--color-ink-muted'),
      signal: color('--color-ink-signal'),
      line: color('--color-line'),
      radiusSm: token('--radius-sm'),
      radiusMd: token('--radius-md'),
      radiusLg: token('--radius-lg'),
      textMd: token('--text-md'),
      textSm: token('--text-sm'),
    }
    probe.remove()
    return out
  })
}

const styleOf = (v: FrameLocator, selector: string, prop: 'fontFamily' | 'fontSize' | 'lineHeight' | 'borderTopColor' | 'borderTopLeftRadius') =>
  v.locator(selector).first().evaluate((el, p) => getComputedStyle(el)[p], prop)

export function appThemeTests() {
  test.beforeAll(async () => {
    fx = await startFixtureHost({
      'fixture ui://fixture/main': { html: fixtureViewHtml() },
      'counter ui://counter/main': { html: appScreenHtml(TEMPLATE, { '{{MINIAPP_ID}}': 'counter', '{{MINIAPP_NAME}}': 'Counter' }) },
      'project-board ui://project-board/index.html': { html: appScreenHtml(BOARD) },
    })
  })

  test.afterAll(async () => {
    await fx?.close()
  })

  test.beforeEach(async ({ page }) => {
    await page.exposeFunction('__viewFrame', (appId: string, instanceId: string, opts: { projectId?: string | null; hostOrigin: string }) =>
      fx.views.frame({ app: { appId, projectId: opts.projectId ?? null }, instanceId, hostOrigin: opts.hostOrigin }),
    )
    await page.goto('/app-frame.html')
    await page.waitForFunction(() => !!(window as any).__appFrame)
  })

  test('a view receives every style variable, the real theme and Centralu\'s own variables, and a theme switch reaches it without a reload', async ({ page }) => {
    await mount(page, 'fixture', 'ui://fixture/main')
    const v = view(page)
    const [connected] = await entries(v, 'connected')
    const ctx = connected.hostContext
    expect(ctx.theme).toBe('dark')
    expect(Object.keys(ctx.styles.variables)).toHaveLength(76)
    expect(ctx.styles.variables).toMatchObject({
      '--color-background-primary': DARK.floor,
      '--color-text-primary': '#f5f5f7',
      '--color-text-warning': '#ffffff',
      '--color-text-danger': '#ff9f97',
      '--font-text-md-size': '13px',
      '--border-radius-md': '4px',
    })
    expect(ctx.centralu.variables).toMatchObject({ '--centralu-signal': '#ffffff', '--centralu-scrollbar-thumb': '#48484a', '--centralu-scrollbar-size': '10px' })

    await showTheme(page, 'light')
    await expect.poll(async () => (await entries(v, 'host-context-changed')).length).toBe(1)
    const [changed] = await entries(v, 'host-context-changed')
    expect(changed.theme).toBe('light')
    expect(changed.styles.variables).toMatchObject({ '--color-background-primary': LIGHT.floor, '--color-text-primary': '#1d1d1f', '--color-text-warning': '#000000' })
    expect(changed.centralu.variables).toMatchObject({ '--centralu-signal': '#000000', '--centralu-scrollbar-thumb': '#c9c9ce' })
    expect(changed).not.toHaveProperty('locale')

    await showTheme(page, 'dark')
    await expect.poll(async () => (await entries(v, 'host-context-changed')).map((c) => c.theme)).toEqual(['light', 'dark'])
    expect(await entries(v, 'connected')).toHaveLength(1)
  })

  test('the body and code fonts and the line height reach a view, and a change is sent to it without a reload (#312 step 5)', async ({ page }) => {
    await mount(page, 'fixture', 'ui://fixture/main')
    const v = view(page)
    const [connected] = await entries(v, 'connected')
    expect(connected.hostContext.styles.variables['--font-sans']).toContain('Apple SD Gothic Neo')
    expect(connected.hostContext.styles.variables['--font-text-md-line-height']).toBe('1.65')

    await page.evaluate(() => (window as any).__typography({ bodyFont: 'Inter', codeFont: 'JetBrains Mono', lineHeight: 'relaxed' }))
    await expect.poll(async () => (await entries(v, 'host-context-changed')).length).toBe(1)
    const [changed] = await entries(v, 'host-context-changed')
    const vars = changed.styles.variables
    expect(vars['--font-sans']).toMatch(/^"Inter", ["']?Pretendard["']?,/)
    expect(vars['--font-sans']).toContain('Apple SD Gothic Neo')
    expect(vars['--font-mono']).toMatch(/^"JetBrains Mono", D2Coding/)
    expect(vars['--font-text-md-line-height']).toBe('1.848')
    expect(vars['--font-heading-md-line-height']).toBe('1.3')
    expect(await entries(v, 'connected')).toHaveLength(1)
  })

  test('the template applies what it receives: its colours, the danger colour and the scrollbar follow the theme', async ({ page }) => {
    await mount(page, 'counter', 'ui://counter/main')
    const v = view(page)
    await expect.poll(() => schemeOf(v)).toBe('dark')
    expect(await colorOf(v, 'body')).toBe(DARK.ink)
    expect(await thumb(v, 'html')).toBe(DARK.thumb)

    await showTheme(page, 'light')
    await expect.poll(() => schemeOf(v)).toBe('light')
    expect(await colorOf(v, 'body')).toBe(LIGHT.ink)
    expect(await colorOf(v, '.error')).toBe(LIGHT.danger)
    expect(await thumb(v, 'html')).toBe(LIGHT.thumb)
    expect(await v.locator('html').evaluate((el) => getComputedStyle(el, '::-webkit-scrollbar').width)).toBe('10px')

    await page.evaluate(() => {
      document.documentElement.style.setProperty('--color-scrollbar-thumb', 'rgb(1, 2, 3)')
      window.dispatchEvent(new CustomEvent('cc-themechange'))
    })
    await expect.poll(() => thumb(v, 'html')).toBe('rgb(1, 2, 3)')
  })

  test('the project board follows light and dark: the signal column, its colour scheme and its scrollbars', async ({ page }) => {
    await page.evaluate((state) => {
      ;(window as any).__mock.appToolHandler = async () => ({ content: [{ type: 'text', text: 'board' }], structuredContent: state })
    }, BOARD_STATE)
    await mount(page, 'project-board', 'ui://project-board/index.html')
    const v = view(page)
    await expect(v.locator('.column.decision .card')).toHaveCount(BOARD_STATE.items.length)
    await expect.poll(() => schemeOf(v)).toBe('dark')
    expect(await colorOf(v, '.column.decision .col-head')).toBe(DARK.signal)
    expect(await thumb(v, '.cards')).toBe(DARK.thumb)

    await showTheme(page, 'light')
    await expect.poll(() => schemeOf(v)).toBe('light')
    expect(await colorOf(v, '.column.decision .col-head')).toBe(LIGHT.signal)
    expect(await colorOf(v, '.card .title')).toBe(LIGHT.ink)
    expect(await thumb(v, '.cards')).toBe(LIGHT.thumb)
    expect(await thumb(v, '.board')).toBe(LIGHT.thumb)
  })

  test('the template takes its type and shape from the theme: its display size, and a changed font, line height and radius', async ({ page }) => {
    await mount(page, 'counter', 'ui://counter/main')
    const v = view(page)
    await expect(v.locator('#count')).toBeVisible()
    await expect.poll(() => styleOf(v, 'button', 'borderTopLeftRadius')).toBe('4px')
    expect(await styleOf(v, '#count', 'fontSize')).toBe('28px')
    await page.evaluate(() => {
      const root = document.documentElement.style
      root.setProperty('--font-sans', '"Inter", -apple-system, sans-serif')
      root.setProperty('--leading-body', '1.452')
      root.setProperty('--radius-md', '6px')
      window.dispatchEvent(new CustomEvent('cc-themechange'))
    })
    await expect.poll(() => styleOf(v, 'body', 'fontFamily')).toMatch(/^"?Inter"?,/)
    expect(parseFloat(await styleOf(v, 'body', 'lineHeight'))).toBeCloseTo(18.876, 2)
    expect(await styleOf(v, 'button', 'borderTopLeftRadius')).toBe('6px')
  })

  for (const { id: preset, base: side } of THEME_PRESETS) {
    test(`the project board takes its colours, type and shape from the theme: ${preset}`, async ({ page }) => {
      await showBoard(page)
      const v = view(page)
      await showPreset(page, preset, side)
      await expect.poll(() => schemeOf(v)).toBe(side)
      const want = await hostValues(page)
      await expect.poll(() => colorOf(v, '.card .title')).toBe(want.ink)
      expect(await colorOf(v, '.column.decision .col-head')).toBe(want.signal)
      expect(await colorOf(v, '.column:not(.decision) .col-head')).toBe(want.muted)
      expect(await styleOf(v, '.card', 'borderTopColor')).toBe(want.line)
      expect(await styleOf(v, '.card', 'borderTopLeftRadius')).toBe(want.radiusMd)
      expect(await styleOf(v, '.column', 'borderTopLeftRadius')).toBe(want.radiusLg)
      expect(await styleOf(v, '.tag', 'borderTopLeftRadius')).toBe(want.radiusSm)
      expect(await styleOf(v, 'body', 'fontSize')).toBe(want.textMd)
      expect(await styleOf(v, '.meta', 'fontSize')).toBe(want.textSm)
    })
  }

  test('the project board follows a changed font, line height and shape without a reload', async ({ page }) => {
    await showBoard(page)
    const v = view(page)
    await expect(v.locator('.card').first()).toBeVisible()
    await page.evaluate(() => {
      const root = document.documentElement.style
      root.setProperty('--font-sans', '"Inter", -apple-system, sans-serif')
      root.setProperty('--font-mono', '"Iosevka Term", ui-monospace, monospace')
      root.setProperty('--leading-body', '1.848')
      root.setProperty('--radius-md', '6px')
      window.dispatchEvent(new CustomEvent('cc-themechange'))
    })
    await expect.poll(() => styleOf(v, 'body', 'fontFamily')).toMatch(/^"?Inter"?,/)
    expect(await styleOf(v, '.num', 'fontFamily')).toMatch(/^"?Iosevka Term"?,/)
    expect(parseFloat(await styleOf(v, 'body', 'lineHeight'))).toBeCloseTo(24.024, 2)
    expect(await styleOf(v, '.card', 'borderTopLeftRadius')).toBe('6px')
    expect(await styleOf(v, '#refresh', 'borderTopLeftRadius')).toBe('6px')
  })

  test('in a panel-narrow view the board stacks its columns: nothing overflows sideways and every card reads in full', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 900 })
    await showBoard(page, BOARD_SPREAD)
    const v = view(page)
    await expect(v.locator('.column')).toHaveCount(BOARD_SPREAD.columns.length)
    const layout = await v.locator('body').evaluate(() => {
      const board = document.querySelector('.board')!
      const header = document.querySelector('header')!
      const cols = [...document.querySelectorAll('.column')].map((c) => c.getBoundingClientRect())
      const titles = [...document.querySelectorAll('.card .title')].map((t) => ({ sw: t.scrollWidth, cw: t.clientWidth, right: t.getBoundingClientRect().right }))
      return {
        width: document.documentElement.clientWidth,
        boardOverflow: board.scrollWidth - board.clientWidth,
        headerOverflow: header.scrollWidth - header.clientWidth,
        lefts: [...new Set(cols.map((c) => Math.round(c.left)))],
        widths: cols.map((c) => Math.round(c.width)),
        tops: cols.map((c) => Math.round(c.top)),
        titles,
      }
    })
    expect(layout.width).toBeLessThan(400)
    expect(layout.boardOverflow).toBeLessThanOrEqual(0)
    expect(layout.headerOverflow).toBeLessThanOrEqual(0)
    expect(layout.lefts).toHaveLength(1)
    for (const w of layout.widths) expect(w).toBeGreaterThan(layout.width - 40)
    expect(layout.tops).toEqual([...layout.tops].sort((a, b) => a - b))
    for (const t of layout.titles) expect(t.right).toBeLessThanOrEqual(layout.width)
    expect(await v.locator('.column').first().getAttribute('class')).toContain('decision')
  })

  test('in a panel-narrow view a tab per status jumps to that section, and the tab of the section in view follows the scroll', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 900 })
    await page.evaluate((st) => {
      ;(window as any).__mock.appToolHandler = async () => ({ content: [{ type: 'text', text: 'board' }], structuredContent: st })
    }, BOARD_SPREAD)
    const instanceId = fx.open({ projectId: null, appId: 'project-board' }, 'ui://project-board/index.html')
    await page.evaluate((p) => (window as any).__appFrame.mount('a', p), { appId: 'project-board', projectId: null, instanceId, fill: true, className: 'flex flex-col' })
    await page.getByTestId('frame-a').getByTestId('app-frame').evaluate((el: HTMLElement) => (el.style.height = '480px'))
    await expect(page.getByTestId('frame-a').getByTestId('app-frame')).toHaveAttribute('data-phase', 'ready')
    const v = view(page)
    await expect(v.locator('.column')).toHaveCount(BOARD_SPREAD.columns.length)

    const tabs = v.locator('#tabs .tab')
    await expect(tabs).toHaveText(BOARD_SPREAD.columns.map((c) => `${c}2`))
    await expect(v.locator('#tabs')).toBeVisible()
    const current = () => v.locator('#tabs .tab[aria-current]').getAttribute('data-status')
    await expect.poll(current).toBe('Needs decision')

    const offset = (status: string) =>
      v.locator('body').evaluate((_, s) => {
        const board = document.querySelector('.board')!
        const pad = parseFloat(getComputedStyle(board).paddingTop)
        const col = document.querySelector(`.column[data-status="${s}"]`)!
        return Math.round(col.getBoundingClientRect().top - board.getBoundingClientRect().top - pad)
      }, status)

    await v.locator('#tabs .tab[data-status="In review"]').click()
    await expect.poll(async () => Math.abs(await offset('In review'))).toBeLessThanOrEqual(1)
    await expect.poll(current).toBe('In review')

    await v.locator('#tabs .tab[data-status="In review"]').focus()
    await page.keyboard.press('Tab')
    await expect(v.locator('#tabs .tab[data-status="On hold"]')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(async () => Math.abs(await offset('On hold'))).toBeLessThanOrEqual(1)
    await expect.poll(current).toBe('On hold')

    const board = v.locator('.board')
    await board.hover()
    await page.mouse.wheel(0, -100000)
    await expect.poll(() => board.evaluate((b) => b.scrollTop)).toBe(0)
    await expect.poll(current).toBe('Needs decision')
    const inProgress = await offset('In progress')
    await board.evaluate((b, by) => b.scrollBy(0, by), inProgress + 4)
    await expect.poll(current).toBe('In progress')

    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(v.locator('#tabs')).toBeHidden()
  })

  test('on a light theme a view stays transparent on Centralu\'s background', async ({ page }) => {
    await showTheme(page, 'light')
    await mount(page, 'counter', 'ui://counter/main')
    const v = view(page)
    await expect.poll(() => schemeOf(v)).toBe('light')
    await expect(v.locator('#count')).toBeVisible()
    const { inside, outside } = await insideAndOutside(page)
    expect(outside, `page rgb(${outside.join(', ')})`).toEqual([255, 255, 255])
    expect(inside, `frame rgb(${inside.join(', ')})`).toEqual(outside)
  })

  liveTransparencyTest()
}

function liveTransparencyTest() {
  test('a theme switch with a view open keeps it transparent, both ways', async ({ page, browserName }) => {
    test.skip(browserName !== 'webkit', 'only WebKit repaints a frame backdrop after the first paint')
    await mount(page, 'counter', 'ui://counter/main')
    const v = view(page)
    await expect(v.locator('#count')).toBeVisible()
    await expect.poll(() => schemeOf(v)).toBe('dark')
    for (const side of ['light', 'dark'] as const) {
      await showTheme(page, side)
      await expect.poll(() => schemeOf(v)).toBe(side)
      await expect
        .poll(async () => {
          const { inside, outside } = await insideAndOutside(page)
          return inside.join(',') === outside.join(',') ? 'transparent' : `frame rgb(${inside.join(', ')}) on page rgb(${outside.join(', ')})`
        })
        .toBe('transparent')
    }
  })
}
