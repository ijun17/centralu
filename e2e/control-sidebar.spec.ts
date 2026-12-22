import { test, expect, type Page } from '@playwright/test'
import { tokenColor } from './fixtures/tokens.js'
import { setup, newSession, injectApproval, emitEvent } from './fixtures/control.js'
import { entrancesOver } from './fixtures/motion.js'
import { openMock } from './fixtures/mock-page.js'

test('The Add project button sits inside the sidebar, in the Projects row over the project list', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })

  const sidebar = (await page.getByTestId('sidebar').boundingBox())!
  const add = (await page.getByTestId('add-project').boundingBox())!
  const project = (await page.getByTestId('project-alpha').boundingBox())!

  expect(add.x).toBeGreaterThanOrEqual(sidebar.x - 1)
  expect(add.x + add.width).toBeLessThanOrEqual(sidebar.x + sidebar.width + 1)
  const head = (await page.getByTestId('sidebar-projects-head').boundingBox())!
  await expect(page.getByTestId('sidebar-projects-head')).toContainText('Projects')
  expect(add.y).toBeGreaterThanOrEqual(head.y - 1)
  expect(add.y + add.height).toBeLessThanOrEqual(head.y + head.height + 1)
  expect(add.y + add.height).toBeLessThanOrEqual(project.y + 1)
  await expect(page.getByTestId('add-project')).toHaveAccessibleName('Add a folder as a project')
  await expect(page.getByTestId('create-project')).toHaveCount(0)
})

test('The project menu opens below the clicked button, and flips upward when there is no room', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta', '/tmp/gamma'] })

  const geometry = async (name: string) => {
    await page.getByTestId(`project-header-${name}`).hover()
    await page.getByTestId(`project-menu-${name}`).click()
    const menu = page.getByTestId(`project-menu-open-${name}`)
    await expect(menu).toBeVisible()
    await entrancesOver(menu)
    const b = (await page.getByTestId(`project-menu-${name}`).boundingBox())!
    const m = (await menu.boundingBox())!
    const viewport = page.viewportSize()!
    await page.keyboard.press('Escape')
    return { b, m, viewport }
  }

  const alpha = await geometry('alpha')
  expect(alpha.m.y).toBeGreaterThanOrEqual(alpha.b.y + alpha.b.height)
  expect(Math.round(alpha.m.x + alpha.m.width)).toBe(Math.round(alpha.b.x + alpha.b.width))
  expect(alpha.m.y + alpha.m.height).toBeLessThanOrEqual(alpha.viewport.height)

  await page.evaluate(() => {
    const style = document.documentElement.style as CSSStyleDeclaration & { zoom: string }
    style.zoom = '1.1'
    style.setProperty('--text-zoom', '1.1')
  })
  const zoomed = await geometry('alpha')
  const gap = zoomed.m.y - (zoomed.b.y + zoomed.b.height)
  expect(gap).toBeGreaterThanOrEqual(2)
  expect(gap).toBeLessThanOrEqual(8)
  expect(Math.abs(zoomed.m.x + zoomed.m.width - (zoomed.b.x + zoomed.b.width))).toBeLessThanOrEqual(2)
  await page.evaluate(() => {
    const style = document.documentElement.style as CSSStyleDeclaration & { zoom: string }
    style.zoom = '1'
    style.setProperty('--text-zoom', '1')
  })

  await page.setViewportSize({ width: 1200, height: 276 })
  const gamma = await geometry('gamma')
  expect(gamma.m.y + gamma.m.height).toBeLessThanOrEqual(gamma.b.y)
  expect(gamma.m.y).toBeGreaterThanOrEqual(0)
})

test('A row menu stays fully on screen even when the sidebar is narrow', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'in a narrow spot')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await page.evaluate(() => (window as any).__store.getState().setSidebarWidth(0))

  await page.getByTestId('project-menu-alpha').click()
  const pm = (await page.getByTestId('project-menu-open-alpha').boundingBox())!
  expect(pm.x).toBeGreaterThanOrEqual(0)
  await page.keyboard.press('Escape')

  await page.getByTestId(`session-menu-${id}`).click()
  const sm = (await page.getByTestId(`session-menu-open-${id}`).boundingBox())!
  expect(sm.x).toBeGreaterThanOrEqual(0)
})

test('Pressing the ⋯ of an open row menu closes it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'a menu to close')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.getByTestId('project-menu-alpha').click()
  await expect(page.getByTestId('project-menu-open-alpha')).toBeVisible()
  await page.getByTestId('project-menu-alpha').click()
  await expect(page.getByTestId('project-menu-open-alpha')).toHaveCount(0)

  await page.getByTestId(`session-menu-${id}`).click()
  await expect(page.getByTestId(`session-menu-open-${id}`)).toBeVisible()
  await page.getByTestId(`session-menu-${id}`).click()
  await expect(page.getByTestId(`session-menu-open-${id}`)).toHaveCount(0)
})

test('Clicking a project name while viewing one of its sessions opens the project screen (reported by the person, 2026-09-28)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await newSession(page, 'alpha', 'task')
  await expect(page.getByTestId('prompt-input')).toBeVisible()
  await expect(page.getByTestId('project-view')).toHaveCount(0)

  await page.getByTestId('project-header-alpha').click()
  await expect(page.getByTestId('project-view')).toBeVisible()
  await expect(page.getByTestId('project-view-name')).toHaveText('alpha')

  await page.getByTestId('project-alpha').locator('[data-testid^="session-row-"]').first().click()
  await expect(page.getByTestId('project-view')).toHaveCount(0)
  await page.getByTestId('project-header-beta').click()
  await expect(page.getByTestId('project-view-name')).toHaveText('beta')
})

const sessionRows = (page: Page, project: string) =>
  page.getByTestId(`project-${project}`).locator('[data-testid^="session-row-"]')

test("Sidebar: the arrow folds and unfolds a project's session rows (#205)", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await newSession(page, 'alpha', 'task')
  await expect(sessionRows(page, 'alpha')).toHaveCount(1)

  await page.getByTestId('project-fold-alpha').click()
  await expect(sessionRows(page, 'alpha')).toHaveCount(0)
  await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-folded', 'true')
  await expect(page.getByTestId('project-header-alpha')).toBeVisible()
  await expect(page.getByTestId('project-beta')).not.toHaveAttribute('data-folded', 'true')

  await page.getByTestId('project-fold-alpha').click()
  await expect(sessionRows(page, 'alpha')).toHaveCount(1)
  await expect(page.getByTestId('project-alpha')).not.toHaveAttribute('data-folded', 'true')
})

test('Sidebar: clicking the name opens the project screen instead of folding (#205)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await expect(page.getByTestId('project-view')).toHaveCount(0)

  await page.getByTestId('project-header-alpha').click()
  await expect(page.getByTestId('project-view')).toBeVisible()
  await expect(sessionRows(page, 'alpha')).toHaveCount(1)

  await sessionRows(page, 'alpha').first().click()
  await expect(page.getByTestId('project-view')).toHaveCount(0)
  await page.getByTestId('project-fold-alpha').click()
  await page.getByTestId('project-header-alpha').click()
  await expect(page.getByTestId('project-view')).toBeVisible()
  await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-folded', 'true')
  await expect(sessionRows(page, 'alpha')).toHaveCount(0)
})

test('Sidebar: folding survives a restart (#205)', async ({ page }) => {
  const register = async () => {
    await page.evaluate(() => {
      ;(window as any).__mock.nextPickedDirectory = '/tmp/alpha'
    })
    await page.getByTestId('add-project').click()
    await expect(page.getByTestId('project-alpha')).toBeVisible()
    if (await page.getByTestId('new-session-dialog').isVisible()) await page.keyboard.press('Escape')
    return page.evaluate(() => Object.keys((window as any).__store.getState().projects)[0] as string)
  }
  await openMock(page)
  await page.getByTestId('grid-button').click()
  const id = await register()

  await page.getByTestId('project-fold-alpha').click()
  await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-folded', 'true')
  expect(await page.evaluate(() => (window as any).__mock.workspaceSnapshot?.foldedProjects)).toEqual([id])

  await page.reload()
  expect(await register()).toBe(id)
  await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-folded', 'true')
  await expect(page.getByTestId('project-fold-alpha')).toHaveAttribute('aria-label', 'Expand alpha')
})

async function hoverSummary(page: Page, name: string) {
  const line = page.getByTestId(`fold-summary-${name}`)
  await expect(line.locator('[data-leaving]')).toHaveCount(0)
  await line.hover()
}


test("Sidebar: a marker appears on the name row when a folded project's session is waiting for approval (#205)", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await newSession(page, 'alpha', 'A task')
  await newSession(page, 'beta', 'B task')
  await page.getByTestId('project-fold-alpha').click()
  await expect(sessionRows(page, 'alpha')).toHaveCount(0)

  await injectApproval(page, 0, { kind: 'command', command: 'ls -la', cwd: '/tmp/alpha' })

  const mark = page.getByTestId('fold-summary-alpha').locator('[data-state="waiting_approval"]')
  await expect(mark).toHaveText('1')
  await expect(mark).toHaveAttribute('data-look', 'waiting')
  await expect(mark.locator('> span')).toHaveCSS('border-top-color', await tokenColor(page, '--color-ink-signal'))
  await expect(mark.locator('> span')).toHaveCSS('border-top-width', '2px')
  await hoverSummary(page, 'alpha')
  await expect(page.getByTestId('fold-summary-tip-alpha')).toContainText('1 awaiting approval')
  await expect(page.getByTestId('fold-summary-beta').locator('[data-state="working"]')).toHaveText('1')
})

test('Sidebar: a session paused on its own background work has its own chip after working, not a working count (#2146)', async ({ page }, testInfo) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'A task')
  const task = { id: 'bg-1', kind: 'shell', description: 'tail', status: 'running' }
  await page.evaluate(
    ({ sid, task }) => (window as any).__store.setState((s: any) => ({ sessions: { ...s.sessions, [sid]: { ...s.sessions[sid], state: 'waiting_input', backgroundTasks: [task] } } })),
    { sid: id, task },
  )
  const line = page.getByTestId('fold-summary-alpha')
  const chip = line.locator('[data-state="background"]')
  await expect(chip).toHaveText('1')
  await expect(chip).toHaveAttribute('data-look', 'idle')
  await expect(chip.getByTestId('fold-summary-background-dot')).toBeVisible()
  await expect(line.locator('[data-state="working"]')).toHaveCount(0)
  await hoverSummary(page, 'alpha')
  await expect(page.getByTestId('fold-summary-tip-alpha')).toContainText('1 waiting on background work')
  const box = (await line.boundingBox())!
  await page.screenshot({ path: testInfo.outputPath('project-line-background.png'), clip: { x: 0, y: box.y - 10, width: box.x + box.width + 12, height: box.height + 20 } })
})

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`Sidebar: a project line's chip fades in and out instead of popping, then is gone (#2146, reduced motion: ${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion })
    await setup(page, { projects: ['/tmp/alpha'] })
    const id = await newSession(page, 'alpha', 'A task')
    const setTasks = (tasks: unknown[]) =>
      page.evaluate(
        ({ sid, tasks }) => (window as any).__store.setState((s: any) => ({ sessions: { ...s.sessions, [sid]: { ...s.sessions[sid], state: 'waiting_input', backgroundTasks: tasks } } })),
        { sid: id, tasks },
      )
    const chip = page.getByTestId('fold-summary-alpha').locator('[data-state="background"]')
    await setTasks([{ id: 'bg-1', kind: 'shell', description: 'tail', status: 'running' }])
    await expect(chip).toHaveText('1')
    await expect(chip).not.toHaveAttribute('data-leaving', /.*/)
    await page.evaluate(() => {
      const w = window as any
      w.__leaving = new Promise((resolve) => {
        const watch = new MutationObserver(() => {
          const el = document.querySelector('[data-testid="fold-summary-alpha"] [data-state="background"]')
          if (el?.getAttribute('data-leaving')) resolve(el.textContent)
        })
        watch.observe(document.body, { subtree: true, childList: true, attributes: true })
      })
    })
    await setTasks([])
    expect(await page.evaluate(() => (window as any).__leaving)).toBe('1')
    await expect(chip).toHaveCount(0)
    await expect(page.getByTestId('fold-summary-alpha')).toHaveCount(0)
  })
}

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`Sidebar: the chips that stay on a project line slide over a chip that leaves, not jump (#2202, reduced motion: ${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion })
    await page.clock.install()
    await setup(page, { projects: ['/tmp/alpha'] })
    const working = await newSession(page, 'alpha', 'A task')
    const failed = await newSession(page, 'alpha', 'B task')
    const states = (a: string, b: string) =>
      page.evaluate(
        ({ a, b, working, failed }) =>
          (window as any).__store.setState((s: any) => ({ sessions: { ...s.sessions, [working]: { ...s.sessions[working], state: a }, [failed]: { ...s.sessions[failed], state: b } } })),
        { a, b, working, failed },
      )
    await states('working', 'error')
    const line = page.getByTestId('fold-summary-alpha')
    const stays = line.locator('[data-state="error"]')
    await expect(line.locator('[data-state="working"]')).toHaveText('1')
    await expect(stays).toHaveText('1')
    await entrancesOver(line)
    await page.clock.pauseAt(new Date(Date.now() + 60_000))
    const x = async () => (await stays.boundingBox())!.x
    const before = await x()

    await states('idle', 'error')
    await expect(line.locator('[data-state="working"][data-leaving]')).toHaveCount(1)
    await line.evaluate((el) => {
      for (const a of el.getAnimations({ subtree: true })) {
        const end = Number(a.effect?.getComputedTiming().endTime)
        if (!Number.isFinite(end)) continue
        a.pause()
        a.currentTime = end / 2
      }
    })
    const half = await x()
    await line.evaluate((el) => {
      for (const a of el.getAnimations({ subtree: true })) if (Number.isFinite(Number(a.effect?.getComputedTiming().endTime))) a.finish()
    })
    const end = await x()
    await page.clock.runFor(151)
    await expect(line.locator('[data-state="working"]')).toHaveCount(0)
    const after = await x()
    expect(after).toBeGreaterThan(before + 15)
    if (motion === 'reduce') {
      expect(half).toBeCloseTo(before, 0)
    } else {
      expect(half).toBeGreaterThan(before + 2)
      expect(half).toBeLessThan(after - 2)
      expect(Math.abs(after - end)).toBeLessThan(1.5)
    }
  })
}

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`Sidebar: the chips on a project line slide over for a chip that arrives, not jump (#2209, reduced motion: ${motion})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion })
    await setup(page, { projects: ['/tmp/alpha'] })
    const working = await newSession(page, 'alpha', 'A task')
    const failed = await newSession(page, 'alpha', 'B task')
    const states = (a: string, b: string) =>
      page.evaluate(
        ({ a, b, working, failed }) =>
          (window as any).__store.setState((s: any) => ({ sessions: { ...s.sessions, [working]: { ...s.sessions[working], state: a }, [failed]: { ...s.sessions[failed], state: b } } })),
        { a, b, working, failed },
      )
    const line = page.getByTestId('fold-summary-alpha')
    const stays = line.locator('[data-state="error"]')
    const finishAll = () => line.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).forEach((a) => a.finish()))
    await states('idle', 'error')
    await expect(line.locator('[data-state="working"]')).toHaveCount(0)
    await expect(stays).toHaveText('1')
    await entrancesOver(line)
    const x = async () => (await stays.boundingBox())!.x
    const before = await x()

    await page.addStyleTag({ content: '.cc-chip-in { animation-play-state: paused !important; }' })
    await states('working', 'error')
    await expect(line.locator('[data-state="working"]')).toHaveText('1')
    await line.evaluate((el) => {
      for (const a of el.getAnimations({ subtree: true })) {
        const end = Number(a.effect?.getComputedTiming().endTime)
        if (!Number.isFinite(end)) continue
        a.pause()
        a.currentTime = end / 2
      }
    })
    const half = await x()
    await finishAll()
    const after = await x()
    expect(after).toBeLessThan(before - 15)
    if (motion === 'reduce') {
      expect(half).toBeCloseTo(after, 0)
    } else {
      expect(half).toBeLessThan(before - 2)
      expect(half).toBeGreaterThan(after + 2)
    }
  })
}

test("Sidebar: a chip that arrives on a project line leaves the line's tooltip open (#2209)", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const working = await newSession(page, 'alpha', 'A task')
  const failed = await newSession(page, 'alpha', 'B task')
  const states = (a: string, b: string) =>
    page.evaluate(
      ({ a, b, working, failed }) =>
        (window as any).__store.setState((s: any) => ({ sessions: { ...s.sessions, [working]: { ...s.sessions[working], state: a }, [failed]: { ...s.sessions[failed], state: b } } })),
      { a, b, working, failed },
    )
  await states('idle', 'error')
  const line = page.getByTestId('fold-summary-alpha')
  await expect(line).toBeVisible()
  await hoverSummary(page, 'alpha')
  const tip = page.getByTestId('fold-summary-tip-alpha')
  await expect(tip).toBeVisible()
  await states('working', 'error')
  await expect(line.locator('[data-state="working"]')).toHaveText('1')
  await expect(line.locator('[data-state="working"]')).toBeVisible()
  await expect(tip).toBeVisible()
  await expect(tip).toContainText('1 working')
})

test('Sidebar: a project keeps its count on the name row when it is open, folded, and opened again (owner, 2026-11-05)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'A task')
  await page.evaluate((sid) => (window as any).__store.setState((s: any) => ({ sessions: { ...s.sessions, [sid]: { ...s.sessions[sid], state: 'working' } } })), id)
  const count = page.getByTestId('fold-summary-alpha').locator('[data-state="working"]')
  await expect(sessionRows(page, 'alpha')).toHaveCount(1)
  await expect(count).toHaveText('1')
  await page.getByTestId('project-fold-alpha').click()
  await expect(sessionRows(page, 'alpha')).toHaveCount(0)
  await expect(count).toHaveText('1')
  await page.getByTestId('project-fold-alpha').click()
  await expect(sessionRows(page, 'alpha')).toHaveCount(1)
  await expect(count).toHaveText('1')
})

test('Sidebar: navigating from the inbox to a session in a folded project unfolds it (#205)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await newSession(page, 'alpha', 'A task')
  await newSession(page, 'beta', 'B task')
  await page.getByTestId('project-fold-alpha').click()
  await injectApproval(page, 0, { kind: 'command', command: 'ls -la', cwd: '/tmp/alpha' })

  await page.getByTestId('counter').click()
  await page.locator('[data-testid^="inbox-item-"]').first().click()
  await page.getByTestId('pane-open-session').click()
  await expect(page.getByTestId('inbox')).toBeHidden()

  await expect(page.getByTestId('approval-card')).toBeVisible()
  await expect(page.getByTestId('project-alpha')).not.toHaveAttribute('data-folded', 'true')
  await expect(sessionRows(page, 'alpha')).toHaveCount(1)
  expect(await page.evaluate(() => (window as any).__mock.workspaceSnapshot?.foldedProjects)).toEqual([])
})

test('The sidebar uses only one row per project (vertical space)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const header = (await page.getByTestId('project-header-alpha').boundingBox())!
  const row = (await page.locator('[data-testid^="session-row-"]').first().boundingBox())!
  expect(header.height).toBeLessThanOrEqual(row.height)

  await expect(page.getByTestId('project-tip-alpha')).toBeHidden()
  await page.getByTestId('project-header-alpha').hover()
  await expect(page.getByTestId('project-tip-alpha')).toBeVisible()
  await expect(page.getByTestId('project-tip-alpha')).toContainText('/tmp/alpha')
})

test('An open project with no session and no app has no gap under its header', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const gapUnderHeader = () =>
    page.getByTestId('project-alpha').evaluate((section) => {
      const cs = getComputedStyle(section)
      const contentBottom = section.getBoundingClientRect().bottom - parseFloat(cs.borderBottomWidth) - parseFloat(cs.paddingBottom)
      const header = section.firstElementChild!
      return contentBottom - (header.getBoundingClientRect().bottom + parseFloat(getComputedStyle(header).marginBottom))
    })
  const notNow = page.getByTestId('trust-ask-no-alpha')
  if (await notNow.isVisible()) await notNow.click()
  await expect(page.getByTestId('trust-ask-alpha')).toHaveCount(0)
  await expect(page.getByTestId('project-alpha')).not.toHaveAttribute('data-folded', /.*/)
  await expect(page.locator('[data-testid^="session-row-"]')).toHaveCount(0)
  expect(await gapUnderHeader()).toBeCloseTo(0, 0)

  await newSession(page, 'alpha', 'task')
  await expect(page.locator('[data-testid^="session-row-"]')).toHaveCount(1)
  expect(await gapUnderHeader()).toBeGreaterThan(20)
})

test("Hovering the project's name says how many files are uncommitted, and the line carries no bare number", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [
      { path: 'a.ts', staged: false, status: 'M' },
      { path: 'b.ts', staged: false, status: 'M' },
    ]
  })
  await newSession(page, 'alpha', 'task')
  await emitEvent(page, 0, { type: 'turn_complete' })

  await page.getByTestId('project-header-alpha').hover()
  await expect(page.getByTestId('project-detail-changed-alpha')).toContainText('2 uncommitted files')
  await expect(page.getByTestId('mark-changed-alpha')).toHaveCount(0)
})

test("The row above's bottom line and the row below's top line land at the same spot", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const ids = await page.evaluate(() =>
    Object.keys((window as never as { __store: any }).__store.getState().sessions),
  )

  const lineY = async (id: string, half: 'top' | 'bottom') =>
    page.evaluate(
      async ({ sel, half }: { sel: string; half: 'top' | 'bottom' }) => {
        const el = (document.querySelector(sel) as HTMLElement).closest('li') as HTMLElement
        const r = el.getBoundingClientRect()
        const over = () => {
          const dt = new DataTransfer()
          dt.setData('application/x-cc-session', 'dragged')
          dt.setData('application/x-cc-under.', 'dragged')
          el.dispatchEvent(
            new DragEvent('dragover', {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              clientY: half === 'top' ? r.top + 2 : r.bottom - 2,
            }),
          )
        }
        let cs = getComputedStyle(el, '::after')
        for (let i = 0; i < 30 && cs.content === 'none'; i++) {
          over()
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
          cs = getComputedStyle(el, '::after')
        }
        if (cs.content !== 'none') {
          const h = parseFloat(cs.height) || 0
          return cs.top !== 'auto' && cs.top !== ''
            ? r.top + parseFloat(cs.top)
            : r.bottom - parseFloat(cs.bottom) - h
        }
        const inset = /(-?\d+(?:\.\d+)?)px\s+(-?\d+(?:\.\d+)?)px\s+\d/.exec(getComputedStyle(el).boxShadow)
        if (!inset) return Number.NaN
        const dy = parseFloat(inset[2]!)
        return dy > 0 ? r.top : r.bottom + dy
      },
      { sel: `[data-testid="session-row-${id}"]`, half },
    )

  const below = await lineY(ids[0]!, 'bottom')
  const above = await lineY(ids[1]!, 'top')
  expect(Math.abs(below - above)).toBeLessThanOrEqual(1)
})

test('Dragging a session reorders it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')

  const order = async () =>
    page.evaluate(() => {
      const s = (window as any).__store.getState()
      return Object.values(s.sessions).map((x: any) => x.name)
    })
  expect(await order()).toEqual(['first', 'second'])

  const ids = await page.evaluate(() => Object.keys((window as any).__store.getState().sessions))
  await page.dragAndDrop(`[data-testid="session-row-${ids[1]}"]`, `[data-testid="session-row-${ids[0]}"]`, {
    targetPosition: { x: 10, y: 2 },
  })

  await expect.poll(order).toEqual(['second', 'first'])
})

test('Dragging a project reorders it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })

  const order = async () =>
    page.evaluate(() => Object.values((window as any).__store.getState().projects).map((p: any) => p.name))
  expect(await order()).toEqual(['alpha', 'beta'])

  await page.dragAndDrop('[data-testid="project-header-beta"]', '[data-testid="project-alpha"]', {
    targetPosition: { x: 10, y: 2 },
  })

  await expect.poll(order).toEqual(['beta', 'alpha'])
})

test("The sidebar's project menu and delete button align on the same vertical line", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.getByTestId('project-header-alpha').hover()
  await page.getByTestId(`session-row-${id}`).hover()

  const plus = (await page.getByTestId('project-menu-alpha').boundingBox())!
  const dots = (await page.getByTestId(`session-menu-${id}`).boundingBox())!

  expect(Math.abs(plus.x + plus.width - (dots.x + dots.width))).toBeLessThanOrEqual(1)
})

test('Renaming a session in the sidebar sticks — the automatic name never overwrites it afterward', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'This session is being continued from a previous conversation')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  const row = page.getByTestId(`session-row-${id}`)
  await expect(row).toContainText('This session is being continued')

  await page.getByTestId(`session-menu-${id}`).click()
  await page.getByTestId(`rename-session-${id}`).click()
  const input = page.getByTestId(`session-name-input-${id}`)
  await input.fill('Guard MCP')
  await input.press('Enter')

  await expect(page.getByTestId(`session-row-${id}`)).toContainText('Guard MCP')

  await emitEvent(page, 0, { type: 'session_title', title: 'This session is being continued…', auto: true })
  await expect(page.getByTestId(`session-row-${id}`)).toContainText('Guard MCP')
})

test('Switching away from the window mid-rename keeps the edit open, and saves nothing half-typed (#842 item 14)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'original name')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.getByTestId(`session-row-${id}`).dblclick()
  const input = page.getByTestId(`session-name-input-${id}`)
  await input.fill('half')
  await page.evaluate(() => {
    const real = document.hasFocus.bind(document)
    ;(window as any).__realHasFocus = real
    document.hasFocus = () => false
    ;(document.activeElement as HTMLElement).blur()
  })
  await expect(input).toBeVisible()
  expect(await page.evaluate((sid) => (window as any).__store.getState().sessions[sid].name, id)).toBe('original name')

  await page.evaluate(() => {
    document.hasFocus = (window as any).__realHasFocus
  })
  await input.focus()
  await page.keyboard.type(' done')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId(`session-row-${id}`)).toContainText('half done')
})

test('Back in the window without the field getting focus again, the rename is saved rather than left open (#842 item 14)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'original name')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.getByTestId(`session-row-${id}`).dblclick()
  const input = page.getByTestId(`session-name-input-${id}`)
  await input.fill('renamed meanwhile')
  await page.evaluate(() => {
    const real = document.hasFocus.bind(document)
    document.hasFocus = () => false
    ;(document.activeElement as HTMLElement).blur()
    document.hasFocus = real
    window.dispatchEvent(new FocusEvent('focus'))
  })
  await expect(input).toHaveCount(0)
  await expect(page.getByTestId(`session-row-${id}`)).toContainText('renamed meanwhile')
})

test('Pressing Escape while editing the name leaves the old name unchanged', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'original name')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.getByTestId(`session-row-${id}`).dblclick()
  const input = page.getByTestId(`session-name-input-${id}`)
  await input.fill('abandoned name')
  await input.press('Escape')

  await expect(page.getByTestId(`session-row-${id}`)).toContainText('original name')
})

test('When a rename fails, the list stays unchanged and the person is told', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'original name')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((sid: string) => {
    ;(window as any).__mock.sessions.delete(sid)
  }, id)

  await page.getByTestId(`session-row-${id}`).dblclick()
  const input = page.getByTestId(`session-name-input-${id}`)
  await input.fill('new name')
  await input.press('Enter')

  await expect(page.getByTestId('toast')).toContainText('Could not rename')
  await expect(page.getByTestId(`session-row-${id}`)).toContainText('original name')
})

test('The list does not shift while dragging to reorder', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const ids = await page.evaluate(() => Object.keys((window as any).__store.getState().sessions))

  const rowBox = async () => (await page.getByTestId(`session-row-${ids[1]}`).boundingBox())!
  const before = await rowBox()

  await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="session-row-${id}"]`)!.parentElement!
    const dt = new DataTransfer()
    dt.setData('application/x-cc-session', 'other')
    dt.setData('application/x-cc-under.', 'other')
    const r = el.getBoundingClientRect()
    el.dispatchEvent(
      new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + 2 }),
    )
  }, ids[0])

  const after = await rowBox()
  expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(0.5)
  expect(Math.abs(after.height - before.height)).toBeLessThanOrEqual(0.5)
})
