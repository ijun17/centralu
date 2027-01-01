import { test, expect, type Page } from '@playwright/test'
import { setup, newSession } from './fixtures/control.js'

test('3-lane layout: the evidence panel sits alongside the conversation and collapses with ⌘⌥B', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await expect(page.getByTestId('chat-stream')).toBeVisible()
  await expect(page.getByTestId('evidence-panel')).toBeVisible()
  await expect(page.getByTestId('evidence-project')).toContainText('alpha')

  await page.keyboard.press('ControlOrMeta+Alt+b')
  await expect(page.getByTestId('evidence-panel')).toBeHidden()
  await expect(page.getByTestId('chat-stream')).toBeVisible()

  const snap = await page.evaluate(() => (window as any).__mock.workspaceSnapshot)
  expect(snap?.panelOpen).toBe(false)

  await page.keyboard.press('ControlOrMeta+Alt+b')
  await expect(page.getByTestId('evidence-panel')).toBeVisible()
})

test("A project's git, files and viewer can be viewed without any session (dogfooding finding: could not find where to look)", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
    m.fsState.entries[''] = [{ name: 'README.md', path: 'README.md', isDir: false, ignored: false }]
  })

  await page.getByTestId('project-header-alpha').click()
  await expect(page.getByTestId('project-view')).toBeVisible()

  await expect(page.getByTestId('evidence-panel')).toBeVisible()
  await expect(page.getByTestId('evidence-file-src/a.ts')).toBeVisible()
  await page.getByTestId('evidence-tab-files').click()
  await expect(page.getByTestId('file-README.md')).toBeVisible()
})

test('Clicking a changed file opens the diff in a wide overlay, and Escape returns to the untouched conversation', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
    m.gitState.diffs['src/a.ts'] = '@@ -1 +1 @@\n-old()\n+next()'
  })
  await newSession(page, 'alpha', 'fix this function')

  await expect(page.getByTestId('evidence-change-count')).toHaveText('1')
  await page.getByTestId('evidence-file-src/a.ts').click()

  await expect(page.getByTestId('overlay')).toBeVisible()
  await expect(page.getByTestId('diff-view')).toContainText('next()')

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('overlay')).toBeHidden()
  await expect(page.getByTestId('chat-stream')).toContainText('fix this function')
})

test('A file opened from the file tree appears in the same overlay', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [{ name: 'README.md', path: 'README.md', isDir: false, ignored: false }]
    m.fsState.files['README.md'] = '# Alpha\nThis needs to be readable'
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('evidence-tab-files').click()
  await page.getByTestId('file-README.md').click()
  await expect(page.getByTestId('overlay')).toBeVisible()
  await expect(page.getByTestId('viewer-path')).toContainText('README.md')

  await page.getByTestId('overlay-close').click()
  await expect(page.getByTestId('overlay')).toBeHidden()
})

test('The overlay covers only the conversation — the handle to open the next file must remain', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [
      { name: 'a.ts', path: 'a.ts', isDir: false, ignored: false },
      { name: 'b.ts', path: 'b.ts', isDir: false, ignored: false },
    ]
    m.fsState.files['a.ts'] = 'first file'
    m.fsState.files['b.ts'] = 'second file'
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('evidence-tab-files').click()
  await page.getByTestId('file-a.ts').click()
  await expect(page.getByTestId('overlay')).toBeVisible()
  await expect(page.getByTestId('viewer-path')).toContainText('a.ts')

  const edges = async () => {
    const o = (await page.getByTestId('overlay').boundingBox())!
    const p = (await page.getByTestId('evidence-panel').boundingBox())!
    return { overlayRight: o.x + o.width, panelLeft: p.x }
  }
  const viewerEdges = await edges()
  expect(viewerEdges.overlayRight).toBeLessThanOrEqual(viewerEdges.panelLeft + 1)

  await page.getByTestId('file-b.ts').click()
  await expect(page.getByTestId('viewer-path')).toContainText('b.ts')
})

test('The Git overlay follows the same rule — it does not cover the change list', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
    m.gitState.diffs['src/a.ts'] = '@@ -1 +1 @@\n-old()\n+first()'
    m.fsState.entries[''] = [{ name: 'notes.md', path: 'notes.md', isDir: false, ignored: false }]
    m.fsState.files['notes.md'] = 'This needs to be readable'
  })
  await newSession(page, 'alpha', 'fix both files')

  await page.getByTestId('evidence-file-src/a.ts').click()
  await expect(page.getByTestId('overlay')).toBeVisible()
  await expect(page.getByTestId('diff-view')).toContainText('first()')

  const o = (await page.getByTestId('overlay').boundingBox())!
  const p = (await page.getByTestId('evidence-panel').boundingBox())!
  expect(o.x + o.width).toBeLessThanOrEqual(p.x + 1)

  await page.getByTestId('evidence-tab-files').click()
  await page.getByTestId('file-notes.md').click()
  await expect(page.getByTestId('viewer-path')).toContainText('notes.md')
})

const fromPalette = async (page: Page) => {
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill('Open Git')
  await page.keyboard.press('Enter')
}
const fromPanel = async (page: Page) => {
  await page.getByTestId('evidence-open').click()
  await page.getByTestId('evidence-git-full').click()
}
const WAYS_TO_GIT: [string, number, (page: Page) => Promise<void>][] = [
  ['the palette with the panel closed', 1100, async (page) => {
    await page.getByTestId('evidence-close').click()
    await expect(page.getByTestId('evidence-rail')).toBeVisible()
    await fromPalette(page)
  }],
  ['the palette with the panel on another tab', 1100, async (page) => {
    await page.getByTestId('evidence-tab-files').click()
    await fromPalette(page)
  }],
  ['the palette in a narrow window', 560, fromPalette],
  ['the panel in a narrow window', 560, fromPanel],
]
for (const [from, width, openGit] of WAYS_TO_GIT) {
  test(`The Git view opened from ${from} has the list it speaks of beside it, and a file picked there is shown (#3553)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 })
    await setup(page, { projects: ['/tmp/alpha'] })
    await page.evaluate(() => {
      const m = (window as any).__mock
      m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
      m.gitState.diffs['src/a.ts'] = '@@ -1 +1 @@\n-old()\n+first()'
    })
    await newSession(page, 'alpha', 'fix it')

    await openGit(page)
    await expect(page.getByTestId('overlay')).toContainText('Changes list on the right')
    const file = page.getByTestId('evidence-panel').getByTestId('evidence-file-src/a.ts')
    await expect(file).toBeInViewport()

    await file.click()
    await expect(page.getByTestId('diff-view')).toContainText('first()')
    await expect(page.getByTestId('evidence-panel')).toHaveCount(width < 600 ? 0 : 1)
  })
}

test('Collapsing the panel leaves a rail, and it re-expands from there', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [
      { path: 'a.ts', staged: false, status: 'M' },
      { path: 'b.ts', staged: false, status: 'M' },
    ]
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('evidence-close').click()
  await expect(page.getByTestId('evidence-panel')).toBeHidden()

  const rail = page.getByTestId('evidence-rail')
  await expect(rail).toBeVisible()
  await expect(rail.getByTestId('evidence-open')).toBeVisible()
  await expect(rail.locator('button')).toHaveCount(1)
  await expect(rail.getByTestId('evidence-rail-count')).toHaveCount(0)
  await expect(rail.getByTestId('evidence-rail-running')).toHaveCount(0)
  await page.mouse.move(0, 0)
  await expect(rail.getByRole('tooltip')).toHaveCount(0)
  await expect(rail).toHaveText('')

  await page.getByTestId('evidence-open').click()
  await expect(page.getByTestId('evidence-panel')).toBeVisible()
})

test('Dragging to resize the evidence panel persists after a restart', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const panel = page.getByTestId('evidence-panel')
  const before = (await panel.boundingBox())!.width

  const handle = page.getByTestId('evidence-resize')
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + 2, box.y + 200)
  await page.mouse.down()
  await page.mouse.move(box.x - 160, box.y + 200, { steps: 8 })
  await page.mouse.up()

  const after = (await panel.boundingBox())!.width
  expect(after).toBeGreaterThan(before + 100)

  const snap = await page.evaluate(() => (window as any).__mock.workspaceSnapshot)
  expect(snap?.panelWidth).toBeGreaterThan(before + 100)

  await handle.dblclick()
  await expect.poll(async () => (await panel.boundingBox())!.width, { timeout: 2000 }).toBeCloseTo(340, -1)
})

test("An answering panel's border does not leak over the files/git screen", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)

  await page.evaluate((sid) => {
    const store = (window as any).__store
    store.getState().setGridPanels([{ kind: 'session', sessionId: sid }])
    store.setState((s: any) => ({
      sessions: { ...s.sessions, [sid]: { ...s.sessions[sid], state: 'working' } },
    }))
  }, id)
  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId(`grid-panel-${id}`)).toHaveAttribute('data-look', 'working')

  await page.evaluate(() => (window as any).__store.getState().openGit())
  await expect(page.getByTestId('overlay')).toBeVisible()

  const topAtBorder = await page.evaluate((sid) => {
    const panel = document.querySelector(`[data-testid="grid-panel-${sid}"]`) as HTMLElement | null
    if (!panel) return { found: false, inOverlay: false }
    const r = panel.getBoundingClientRect()
    const el = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + 1))
    return { found: true, inOverlay: !!el?.closest('[data-testid="overlay"]') }
  }, id)
  expect(topAtBorder.found).toBe(true)
  expect(topAtBorder.inOverlay).toBe(true)
})
