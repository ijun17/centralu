import { test, expect, type Locator, type Page } from '@playwright/test'
import { setup, newSession } from './control.js'

const SIDEBAR_FOLD_MS = 100

const rows = (page: Page, project: string) => page.getByTestId(`project-${project}`).locator('[data-testid^="session-row-"]')
const header = (page: Page, project: string) => page.getByTestId(`project-${project}`).locator('header')
const region = (page: Page, project: string) => page.getByTestId(`project-rows-${project}`)
const away = (page: Page) => page.mouse.move(900, 600)

async function foldedProject(page: Page, opts: { sessions?: number } = {}) {
  await page.clock.install()
  await setup(page, { projects: ['/tmp/alpha'] })
  for (let i = 0; i < (opts.sessions ?? 1); i++) await newSession(page, 'alpha', `task ${i + 1}`)
  await page.getByTestId('project-fold-alpha').click()
  await expect(rows(page, 'alpha')).toHaveCount(0)
  await away(page)
  await page.clock.pauseAt(new Date(Date.now() + 60_000))
}

async function emptySpacePoint(page: Page): Promise<{ x: number; y: number; hit: string }> {
  const box = (await header(page, 'alpha').boundingBox())!
  const x = box.x + box.width * 0.62
  const y = box.y + box.height / 2
  const hit = await page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py)
    return el?.closest('button') ? 'a button' : el?.tagName.toLowerCase() === 'header' ? 'the row' : (el?.tagName ?? 'nothing')
  }, [x, y] as const)
  return { x, y, hit }
}

async function clickEmptySpace(page: Page): Promise<string> {
  const pt = await emptySpacePoint(page)
  await page.mouse.click(pt.x, pt.y)
  return pt.hit
}

async function heightsWhileMoving(list: Locator, final?: number): Promise<number[]> {
  const seen: number[] = []
  let still = 0
  for (let i = 0; i < 400 && still < 8; i++) {
    const h = (await list.boundingBox())?.height ?? 0
    still = seen.length > 0 && h === seen[seen.length - 1] && (final === undefined || h === final) ? still + 1 : 0
    seen.push(h)
  }
  return seen
}

const slowFolds = (page: Page) => page.addStyleTag({ content: '.cc-fold, .cc-fold[data-drawn] { transition-duration: 4s !important; }' })

async function heightsAlongTransition(list: Locator): Promise<{ property: string; heights: number[]; headers: number[][] }> {
  return list.evaluate((el) => {
    const t = el.getAnimations().filter((a) => a instanceof CSSTransition && a.transitionProperty === 'grid-template-rows')
    if (t.length !== 1) throw new Error(`expected one grid-template-rows transition, found ${t.length}`)
    const a = t[0] as CSSTransition
    a.pause()
    const total = Number(a.effect?.getComputedTiming().endTime)
    const seen = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      a.currentTime = f * total
      return { height: el.getBoundingClientRect().height, headers: [...document.querySelectorAll('section > header')].map((h) => h.getBoundingClientRect().y) }
    })
    return { property: a.transitionProperty, heights: seen.map((s) => s.height), headers: seen.map((s) => s.headers) }
  })
}

const stillMoving = (list: Locator) => list.evaluate((el) => el.getBoundingClientRect().height < (el.firstElementChild?.scrollHeight ?? 0))

const nondecreasing = (hs: number[]) => hs.every((h, i) => i === 0 || h >= hs[i - 1]!)
const nonincreasing = (hs: number[]) => hs.every((h, i) => i === 0 || h <= hs[i - 1]!)
const smooth = (hs: number[]) => hs.slice(1, 4).every((h) => h > hs[0]! && h < hs[4]!) || hs.slice(1, 4).every((h) => h < hs[0]! && h > hs[4]!)

export function sidebarFoldTests() {
  test('Fold: clicking the empty space of a project row expands and collapses it', async ({ page }) => {
    await foldedProject(page)
    expect(await clickEmptySpace(page)).toBe('the row')
    await expect(rows(page, 'alpha')).toHaveCount(1)
    await expect(page.getByTestId('project-fold-alpha')).toHaveAttribute('aria-label', 'Collapse alpha')
    expect(await page.evaluate(() => (window as any).__mock.workspaceSnapshot?.foldedProjects?.length)).toBe(0)
    expect(await clickEmptySpace(page)).toBe('the row')
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'closing')
    await page.clock.runFor(SIDEBAR_FOLD_MS + 1)
    await expect(rows(page, 'alpha')).toHaveCount(0)
    await expect(page.getByTestId('project-fold-alpha')).toHaveAttribute('aria-label', 'Expand alpha')
  })

  test('Fold: a project that opens or closes keeps its own row and everything above it still, and its space comes with its rows', async ({ page }) => {
    await page.clock.install()
    await setup(page, { projects: ['/tmp/alpha', '/tmp/beta', '/tmp/gamma'] })
    for (const project of ['alpha', 'beta', 'gamma']) await newSession(page, project)
    await page.clock.pauseAt(new Date(Date.now() + 60_000))
    await slowFolds(page)
    const row = async (name: string) => (await header(page, name).boundingBox())!
    const [alpha, beta] = [await row('alpha'), await row('beta')]
    for (const [toggle, first] of [['closing', false], ['opening', true]] as const) {
      await page.getByTestId('project-fold-beta').click()
      await expect(region(page, 'beta')).toHaveAttribute('data-fold', toggle)
      const { heights, headers } = await heightsAlongTransition(region(page, 'beta'))
      for (const at of headers) expect(at.slice(0, 2), toggle).toEqual([alpha.y, beta.y])
      const shut = first ? 0 : 4
      expect(heights[shut], toggle).toBe(0)
      expect(headers[shut]![2], toggle).toBeCloseTo(beta.y + beta.height, 0)
      await region(page, 'beta').evaluate((el) => el.getAnimations().forEach((a) => a.finish()))
      await page.clock.runFor(SIDEBAR_FOLD_MS + 1)
    }
  })

  test('Fold: resting on a folded project row or its buttons does not expand it', async ({ page }) => {
    await foldedProject(page)
    const pt = await emptySpacePoint(page)
    expect(pt.hit).toBe('the row')
    await page.mouse.move(pt.x, pt.y)
    await page.clock.runFor(1000)
    await expect(rows(page, 'alpha')).toHaveCount(0)
    await page.getByTestId('project-header-alpha').hover()
    await page.clock.runFor(1000)
    await expect(rows(page, 'alpha')).toHaveCount(0)
    await page.getByTestId('project-menu-alpha').hover()
    await page.clock.runFor(1000)
    await expect(rows(page, 'alpha')).toHaveCount(0)
  })

  test('Fold: the rows stay in the page while they leave, and go when the exit ends', async ({ page }) => {
    await foldedProject(page)
    await clickEmptySpace(page)
    await expect(rows(page, 'alpha')).toHaveCount(1)
    await clickEmptySpace(page)
    await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-folded', 'true')
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'closing')
    await expect(rows(page, 'alpha')).toHaveCount(1)
    await page.clock.runFor(SIDEBAR_FOLD_MS - 1)
    await expect(rows(page, 'alpha')).toHaveCount(1)
    await page.clock.runFor(2)
    await expect(rows(page, 'alpha')).toHaveCount(0)
    await expect(region(page, 'alpha')).toHaveCount(0)
  })

  test('Fold: clicking again while the rows leave opens them again', async ({ page }) => {
    await foldedProject(page)
    await clickEmptySpace(page)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'opening')
    await clickEmptySpace(page)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'closing')
    await clickEmptySpace(page)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'opening')
    await expect(rows(page, 'alpha')).toHaveCount(1)
    await page.clock.runFor(1000)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'open')
    await expect(rows(page, 'alpha')).toHaveCount(1)
  })

  test('Fold: the height grows and shrinks in steps, never jumping', async ({ page }) => {
    await foldedProject(page, { sessions: 3 })
    await slowFolds(page)
    await clickEmptySpace(page)
    const opening = await heightsAlongTransition(region(page, 'alpha'))
    expect(opening.heights[0]).toBe(0)
    expect(opening.heights[4]).toBeGreaterThan(60)
    expect(nondecreasing(opening.heights)).toBe(true)
    expect(smooth(opening.heights)).toBe(true)
    await clickEmptySpace(page)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'closing')
    const closing = await heightsAlongTransition(region(page, 'alpha'))
    expect(closing.heights[0]).toBe(opening.heights[4])
    expect(closing.heights[4]).toBe(0)
    expect(nonincreasing(closing.heights)).toBe(true)
    expect(smooth(closing.heights)).toBe(true)
  })

  test('Fold: a click on a row while the list is still opening lands', async ({ page }) => {
    await foldedProject(page, { sessions: 2 })
    await slowFolds(page)
    await clickEmptySpace(page)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'opening')
    const first = rows(page, 'alpha').first()
    await expect(first).not.toHaveAttribute('aria-current', 'page')
    await first.click()
    expect(await stillMoving(region(page, 'alpha'))).toBe(true)
    await expect(first).toHaveAttribute('aria-current', 'page')
  })

  test('Fold: the arrow opens and closes a project with the same slide', async ({ page }) => {
    await foldedProject(page)
    await page.getByTestId('project-fold-alpha').click()
    await expect(rows(page, 'alpha')).toHaveCount(1)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'opening')
    await page.getByTestId('project-fold-alpha').click()
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'closing')
    await expect(rows(page, 'alpha')).toHaveCount(1)
    await page.clock.runFor(SIDEBAR_FOLD_MS + 1)
    await expect(rows(page, 'alpha')).toHaveCount(0)
  })

  test('Fold: a list on its way out takes no presses and no focus', async ({ page }) => {
    await foldedProject(page)
    await clickEmptySpace(page)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'opening')
    await page.clock.runFor(300)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'open')
    await clickEmptySpace(page)
    await expect(region(page, 'alpha')).toHaveAttribute('data-fold', 'closing')
    await expect(region(page, 'alpha')).toHaveJSProperty('inert', true)
  })

  test('Fold: before the saved folds are read, a fold neither slides nor waits', async ({ page }) => {
    await page.clock.install()
    await setup(page, { projects: ['/tmp/alpha'] })
    await newSession(page, 'alpha', 'task')
    await page.evaluate(() => (window as any).__store.setState({ workspaceReady: false }))
    await away(page)
    await page.clock.pauseAt(new Date(Date.now() + 60_000))
    await page.getByTestId('project-fold-alpha').click()
    await expect(region(page, 'alpha')).toHaveCount(0)
    await expect(rows(page, 'alpha')).toHaveCount(0)
  })

  test('Fold: with reduced motion the list does not travel, it only fades', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await foldedProject(page, { sessions: 3 })
    await clickEmptySpace(page)
    const list = region(page, 'alpha')
    await expect(rows(page, 'alpha')).toHaveCount(3)
    await expect(list).toHaveCSS('transition-property', 'opacity')
    const opening = await heightsWhileMoving(list)
    expect(new Set(opening).size).toBe(1)
    const full = opening[0]!
    expect(full).toBeGreaterThan(60)
    await clickEmptySpace(page)
    await expect(list).toHaveAttribute('data-fold', 'closing')
    expect((await heightsWhileMoving(list, full)).every((h) => h === full)).toBe(true)
    await expect(rows(page, 'alpha')).toHaveCount(3)
    await page.clock.runFor(SIDEBAR_FOLD_MS + 1)
    await expect(rows(page, 'alpha')).toHaveCount(0)
  })
}

async function sessionWithChildren(page: Page): Promise<string> {
  await page.clock.install()
  await setup(page, { projects: ['/tmp/alpha'] })
  const parent = await newSession(page, 'alpha', 'lead')
  await page.evaluate((p) => {
    const m = (window as any).__mock
    const base = m.heldSessions.get(p)
    for (const n of [1, 2, 3]) m.emit({ type: 'session_created', sessionId: `kid-${n}`, session: { ...base, id: `kid-${n}`, name: `kid ${n}`, askedBy: p, parentSessionId: p } })
  }, parent)
  await expect(page.getByTestId('session-row-kid-3')).toBeVisible()
  await away(page)
  await page.clock.pauseAt(new Date(Date.now() + 60_000))
  return parent
}

export function childrenFoldTests() {
  const kids = (page: Page) => page.locator('[data-testid^="session-row-kid-"]')

  test("Fold: a session's children slide away and back in steps, never jumping", async ({ page }) => {
    const parent = await sessionWithChildren(page)
    await slowFolds(page)
    const group = page.getByTestId(`children-of-${parent}`)
    await page.getByTestId(`children-fold-${parent}`).click()
    await expect(group).toHaveAttribute('data-fold', 'closing')
    const closing = await heightsAlongTransition(group)
    expect(closing.heights[0]).toBeGreaterThan(60)
    expect(closing.heights[4]).toBe(0)
    expect(nonincreasing(closing.heights)).toBe(true)
    expect(smooth(closing.heights)).toBe(true)
    await page.getByTestId(`children-fold-${parent}`).click()
    await expect(group).toHaveAttribute('data-fold', 'opening')
    const opening = await heightsAlongTransition(group)
    expect(nondecreasing(opening.heights)).toBe(true)
    expect(smooth(opening.heights)).toBe(true)
  })

  test("Fold: a session's children fold in 100ms and stay in the page until their exit ends", async ({ page }) => {
    const parent = await sessionWithChildren(page)
    const group = page.getByTestId(`children-of-${parent}`)
    await page.getByTestId(`children-fold-${parent}`).click()
    await expect(group).toHaveAttribute('data-fold', 'closing')
    await expect(kids(page)).toHaveCount(3)
    await page.clock.runFor(SIDEBAR_FOLD_MS - 1)
    await expect(kids(page)).toHaveCount(3)
    await page.clock.runFor(2)
    await expect(kids(page)).toHaveCount(0)
    await expect(group).toHaveCount(0)
  })

  test("Fold: with reduced motion a session's children only fade", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const parent = await sessionWithChildren(page)
    await page.getByTestId(`children-fold-${parent}`).click()
    const group = page.getByTestId(`children-of-${parent}`)
    await expect(group).toHaveCSS('transition-property', 'opacity')
    await page.clock.runFor(SIDEBAR_FOLD_MS + 1)
    await expect(kids(page)).toHaveCount(0)
    await page.getByTestId(`children-fold-${parent}`).click()
    await expect(kids(page)).toHaveCount(3)
    expect(new Set(await heightsWhileMoving(group)).size).toBe(1)
  })
}

export async function assistantWithChildren(page: Page, opts: { current?: string[]; earlier?: string[] } = { current: ['alpha', 'beta'] }): Promise<Record<string, unknown> & { id: string }> {
  await page.clock.install()
  await setup(page, { projects: ['/tmp/consumer'] })
  const orc = await page.evaluate(async () => (await (window as any).__mock.assistant.get()) as Record<string, unknown>)
  await page.evaluate(
    ([o, current, earlier]) => {
      const add = (name: string, askedBy: string) => {
        const child = { ...(o as object), id: `orc-child-${name}`, kind: 'worker', name, askedBy }
        ;(window as any).__mock.emit({ type: 'session_created', sessionId: child.id, session: child })
      }
      for (const n of current) add(n, (o as { id: string }).id)
      for (const n of earlier) add(n, 'orc-gone')
    },
    [orc, opts.current ?? [], opts.earlier ?? []] as const,
  )
  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId('assistant-children')).toHaveCount(0)
  await away(page)
  await page.clock.pauseAt(new Date(Date.now() + 60_000))
  return orc as Record<string, unknown> & { id: string }
}

export function assistantFoldTests() {
  const fold = (page: Page) => page.getByTestId('assistant-fold')
  const button = (page: Page) => page.getByTestId('assistant-button')
  const grid = (page: Page) => page.getByTestId('grid-button')
  const row = (page: Page, name: string) => page.getByTestId(`assistant-child-row-orc-child-${name}`)

  test('Fold: the Assistant children grow in steps, never jumping', async ({ page }) => {
    await assistantWithChildren(page, { current: ['alpha', 'beta', 'gamma'] })
    await slowFolds(page)
    await button(page).click()
    const opening = await heightsAlongTransition(fold(page))
    expect(opening.heights[0]).toBe(0)
    expect(opening.heights[4]).toBeGreaterThan(60)
    expect(nondecreasing(opening.heights)).toBe(true)
    expect(smooth(opening.heights)).toBe(true)
  })

  test('Fold: a press on an Assistant child while the list is still opening lands', async ({ page }) => {
    await assistantWithChildren(page, { current: ['alpha', 'beta', 'gamma'] })
    await slowFolds(page)
    await button(page).click()
    await expect(fold(page)).toHaveAttribute('data-fold', 'opening')
    await row(page, 'alpha').click()
    expect(await stillMoving(fold(page))).toBe(true)
    await expect(row(page, 'alpha')).toHaveAttribute('aria-current', 'page')
  })

  test('Fold: the Assistant children stay in the page until their exit ends', async ({ page }) => {
    await assistantWithChildren(page)
    await button(page).click()
    await expect(row(page, 'alpha')).toBeVisible()
    await grid(page).click()
    await expect(fold(page)).toHaveAttribute('data-fold', 'closing')
    await expect(row(page, 'alpha')).toHaveCount(1)
    await page.clock.runFor(SIDEBAR_FOLD_MS - 1)
    await expect(row(page, 'alpha')).toHaveCount(1)
    await page.clock.runFor(2)
    await expect(row(page, 'alpha')).toHaveCount(0)
    await expect(fold(page)).toHaveCount(0)
  })

  test('Fold: the Assistant children fade in place with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await assistantWithChildren(page)
    await button(page).click()
    await expect(row(page, 'alpha')).toBeVisible()
    await expect(fold(page)).toHaveCSS('transition-property', 'opacity')
    expect(new Set(await heightsWhileMoving(fold(page))).size).toBe(1)
  })
}
