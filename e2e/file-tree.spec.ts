import { expect, test, type Page } from '@playwright/test'
import { setup } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'
import { entrancesOver } from './fixtures/motion.js'

async function seedTree(page: Page, entries: Record<string, { name: string; isDir?: boolean; ignored?: boolean }[]>) {
  await page.evaluate((e: Record<string, { name: string; isDir?: boolean; ignored?: boolean }[]>) => {
    const m = (window as any).__mock
    for (const [dir, items] of Object.entries(e)) {
      m.fsState.entries[dir] = items.map((i) => ({
        name: i.name,
        path: dir ? `${dir}/${i.name}` : i.name,
        isDir: !!i.isDir,
        ignored: !!i.ignored,
      }))
      for (const i of items) if (i.isDir) m.fsState.entries[dir ? `${dir}/${i.name}` : i.name] ??= []
    }
  }, entries)
}

async function openTree(page: Page, prompt = 'work') {
  await startSession(page, 'alpha')
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  await page.getByTestId('prompt-input').fill(prompt)
  await page.getByTestId('prompt-input').press('Enter')
  await page.getByTestId('evidence-tab-files').click()
  await expect(page.getByTestId('file-tree')).toBeVisible()
}

test('right-click → Trash: the row disappears, and it says where it went', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'a.ts' }, { name: 'keep.ts' }] })
  await openTree(page)

  await expect(page.getByTestId('file-a.ts')).toBeVisible()
  await page.getByTestId('file-a.ts').click({ button: 'right' })
  await expect(page.getByTestId('file-menu')).toBeVisible()
  await page.getByTestId('file-menu-trash').click()

  await expect(page.getByTestId('file-a.ts')).toBeHidden()
  await expect(page.getByTestId('file-keep.ts')).toBeVisible()
  await expect(page.getByTestId('toast')).toContainText('Trash')

  expect(await page.evaluate(() => (window as any).__mock.trashed)).toEqual(['a.ts'])
})

test('right-click → reveal in file manager', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'a.ts' }] })
  await openTree(page)

  await page.getByTestId('file-a.ts').click({ button: 'right' })
  await expect(page.getByTestId('file-menu-reveal')).toContainText('Reveal in Finder')
  await page.getByTestId('file-menu-reveal').click()

  await expect(page.getByTestId('file-menu')).toBeHidden()
  expect(await page.evaluate(() => (window as any).__mock.revealed)).toEqual(['a.ts'])
})

test('a file caught by .gitignore can still be sent to Trash', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: '.env.local', ignored: true }] })
  await openTree(page)

  await page.getByTestId('file-.env.local').click({ button: 'right' })
  await page.getByTestId('file-menu-trash').click()
  await expect(page.getByTestId('toast')).toContainText('.env.local')
  expect(await page.evaluate(() => (window as any).__mock.trashed)).toEqual(['.env.local'])
})

test('dropping onto a folder moves the file into it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'src', isDir: true }, { name: 'a.ts' }], src: [] })
  await openTree(page)

  await page.getByTestId('file-a.ts').dragTo(page.getByTestId('dir-src'))

  await expect(page.getByTestId('file-a.ts')).toBeHidden()
  await page.getByTestId('dir-src').click()
  await expect(page.getByTestId('file-src/a.ts')).toBeVisible()
})

test('when the spot is occupied, nothing moves and it says what it collided with', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, {
    '': [{ name: 'src', isDir: true }, { name: 'a.ts' }],
    src: [{ name: 'a.ts' }],
  })
  await openTree(page)

  await page.getByTestId('file-a.ts').dragTo(page.getByTestId('dir-src'))

  await expect(page.getByTestId('toast')).toContainText('src/a.ts already exists')
  await expect(page.getByTestId('file-a.ts')).toBeVisible()
  await page.getByTestId('dir-src').click()
  await expect(page.getByTestId('file-src/a.ts')).toBeVisible()
})

test('dropping into the tree\'s empty space moves the file to the project root', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, {
    '': [{ name: 'src', isDir: true }],
    src: [{ name: 'a.ts' }],
  })
  await openTree(page)
  await page.getByTestId('dir-src').click()
  await expect(page.getByTestId('file-src/a.ts')).toBeVisible()

  await page.getByTestId('file-src/a.ts').dragTo(page.getByTestId('file-drop-root'), {
    targetPosition: { x: 40, y: 120 },
  })

  await expect(page.getByTestId('file-a.ts')).toBeVisible()
  await expect(page.getByTestId('file-src/a.ts')).toBeHidden()
})

test('a file dragged in from Finder lands in the folder it was dropped on', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'src', isDir: true }], src: [] })
  await openTree(page)

  const dt = await page.evaluateHandle(() => {
    const t = new DataTransfer()
    t.items.add(new File(['shot'], 'dropped.png', { type: 'image/png' }))
    return t
  })
  await page.dispatchEvent('[data-testid="file-drop-src"]', 'dragover', { dataTransfer: dt })
  await page.dispatchEvent('[data-testid="file-drop-src"]', 'drop', { dataTransfer: dt })

  await page.getByTestId('dir-src').click()
  await expect(page.getByTestId('file-src/dropped.png')).toBeVisible()
})

test('dropping onto the composer still inserts the path into the sentence, as before', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'a.ts' }] })
  await openTree(page)

  await page.getByTestId('file-a.ts').dragTo(page.getByTestId('input-dropzone'))

  await expect(page.getByTestId('input-dropzone').locator('textarea')).toHaveValue('@a.ts ')
  await expect(page.getByTestId('file-a.ts')).toBeVisible()
})

test('the touched-file indicator attaches only to files touched by a session of this project (#185)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'a.ts' }, { name: 'b.ts' }] })
  await openTree(page)
  await page.evaluate(() => {
    const w = window as any
    const st = w.__store.getState()
    const sid = st.focusedSessionId
    w.__mock.emit({ type: 'files_touched', sessionId: sid, paths: ['b.ts'] })
    const other = { ...st.sessions[sid], id: 'other-project-session', projectId: 'other-project', touchedPaths: ['a.ts'] }
    w.__store.setState({ sessions: { ...w.__store.getState().sessions, [other.id]: other } })
  })

  await expect(page.getByTestId('file-b.ts').getByTitle('Edited by agent')).toBeVisible()
  await expect(page.getByTestId('file-a.ts').getByTitle('Edited by agent')).toHaveCount(0)
})

test('with text zoomed in, the right-click menu still appears where clicked and stays inside the window (#183)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'a.ts' }] })
  await openTree(page)
  await page.evaluate(() => (window as any).__store.getState().setPrefs({ textSize: 1.25 }))
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--text-zoom').trim())).toBe('1.25')

  const row = (await page.getByTestId('file-a.ts').boundingBox())!
  const at = { x: row.x + row.width - 10, y: row.y + row.height / 2 }
  await page.mouse.click(at.x, at.y, { button: 'right' })
  await entrancesOver(page.getByTestId('file-menu'))
  const menu = (await page.getByTestId('file-menu').boundingBox())!
  const viewport = page.viewportSize()!

  expect(menu.x + menu.width).toBeLessThanOrEqual(viewport.width)
  expect(Math.abs(menu.y - at.y)).toBeLessThanOrEqual(4)
})

test('a right-click near the window’s bottom opens the menu upward, rising from the point', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'a.ts' }] })
  await openTree(page)
  const y = page.viewportSize()!.height - 6
  await page.getByTestId('file-a.ts').evaluate((el, clientY) => {
    const r = el.getBoundingClientRect()
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY }))
  }, y)
  const menu = page.getByTestId('file-menu')
  await expect(menu).toBeVisible()
  expect(await menu.getAttribute('class')).toMatch(/(^|\s)cc-hang(\s|$)/)
  await entrancesOver(menu)
  const box = (await menu.boundingBox())!
  expect(Math.round(box.y + box.height)).toBe(y)
  expect(await menu.getAttribute('class')).toContain('shadow-(--shadow-popover-up)')
})

test('after a host resync the tree registers its watches again and re-reads what is open', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'a.ts' }] })
  await openTree(page)
  await expect(page.getByTestId('file-a.ts')).toBeVisible()
  const projectId = await page.evaluate(() => [...(window as any).__mock.watchedDirs.keys()][0] as string)
  expect(projectId).toBeTruthy()

  await page.evaluate(() => {
    const m = (window as any).__mock
    m.watchedDirs.clear()
    m.fsState.entries[''].push({ name: 'b.ts', path: 'b.ts', isDir: false, ignored: false })
    m.setConnectionState('disconnected')
    m.setConnectionState('resync_required')
  })
  await expect.poll(() => page.evaluate((id) => (window as any).__mock.watchedDirs.get(id) as string[] | undefined, projectId)).toEqual([''])
  await expect(page.getByTestId('file-b.ts')).toBeVisible()
})

test('a watch the host refuses is said, and the tree still shows what it read (#841)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'a.ts' }] })
  await page.evaluate(() => {
    ;(window as any).__mock.fs.watch = async () => {
      throw new Error('too many open files')
    }
  })
  await openTree(page)
  await expect(page.getByTestId('file-a.ts')).toBeVisible()
  await expect(page.getByTestId('toast')).toHaveText('The file tree will not follow changes made outside it: too many open files')
})

test('the watch set is sent again after a reconnect and after a resync (#842 item 6)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seedTree(page, { '': [{ name: 'src', isDir: true }], src: [{ name: 'a.ts' }] })
  await openTree(page)
  await page.getByTestId('dir-src').click()
  await expect(page.getByTestId('file-src/a.ts')).toBeVisible()
  const watched = () => page.evaluate(() => (window as any).__mock.watchedDirs.get(Object.keys((window as any).__store.getState().projects)[0]) ?? null)
  await expect.poll(watched).toEqual(['', 'src'])

  await page.evaluate(() => {
    const m = (window as any).__mock
    m.watchedDirs.clear()
    m.setConnectionState('disconnected')
  })
  await expect(page.getByTestId('connection')).toContainText('Disconnected')
  await page.evaluate(() => (window as any).__mock.setConnectionState('connected'))
  await expect.poll(watched).toEqual(['', 'src'])

  await page.evaluate(() => {
    const m = (window as any).__mock
    m.watchedDirs.clear()
    m.setConnectionState('resync_required')
  })
  await expect.poll(watched).toEqual(['', 'src'])
})
