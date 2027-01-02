import { expect, test, type Page } from '@playwright/test'
import { openSessionDialog, startSession } from './fixtures/new-session.js'
import { unstar } from './fixtures/control.js'
import { openMock } from './fixtures/mock-page.js'
import { heldFocusWhenPressed, pressWhenDrawn } from './fixtures/press-when-drawn.js'

const answers = (page: Page) => page.evaluate(() => (window as any).__mock.approvalAnswers as unknown[])

async function sessionWithApproval(page: Page): Promise<string> {
  await openMock(page)
  await page.evaluate(() => ((window as any).__mock.nextPickedDirectory = '/tmp/alpha'))
  await page.getByTestId('add-project').click()
  await startSession(page, 'alpha')
  await expect(page.getByTestId('session-view')).toBeVisible()
  const sessionId = await page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.evaluate(
    (sid) => (window as any).__mock.requestApproval(sid, { kind: 'command', command: 'rm -rf build', cwd: '/tmp/alpha' }, 'r-hidden'),
    sessionId,
  )
  await expect(page.getByTestId('approval-card')).toBeVisible()
  return sessionId
}

test('while the delete-confirmation dialog is open, y and n do not reach the approval card behind it (#158)', async ({ page }) => {
  const sessionId = await sessionWithApproval(page)
  await unstar(page, sessionId)

  await page.getByTestId(`session-menu-${sessionId}`).click()
  await page.getByTestId(`delete-session-${sessionId}`).click()
  await expect(page.getByTestId('confirm-delete')).toBeVisible()
  for (const k of ['y', 'n', 'a']) await page.keyboard.press(k)

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
  await expect(page.getByTestId('approval-card')).toBeVisible()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('y')
  await expect.poll(() => answers(page)).toEqual([{ sessionId, requestId: 'r-hidden', decision: 'allow' }])
})

test('y and n pressed in a focused <select> do not answer the approval card (#1143)', async ({ page }) => {
  const sessionId = await sessionWithApproval(page)
  await page.evaluate(() => {
    const s = document.createElement('select')
    s.id = 'probe-select'
    s.innerHTML = '<option>yes</option><option>no</option>'
    document.body.appendChild(s)
    s.focus()
  })
  for (const k of ['y', 'n', 'a']) await page.keyboard.press(k)
  await expect(page.getByTestId('approval-card')).toBeVisible()
  expect(await answers(page)).toEqual([])
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('y')
  await expect.poll(() => answers(page)).toEqual([{ sessionId, requestId: 'r-hidden', decision: 'allow' }])
})

async function freshSession(page: Page): Promise<string> {
  await openMock(page)
  await page.evaluate(() => ((window as any).__mock.nextPickedDirectory = '/tmp/alpha'))
  await page.getByTestId('add-project').click()
  await startSession(page, 'alpha')
  await expect(page.getByTestId('session-view')).toBeVisible()
  return page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
}

test('↑/↓ pressed inside a field of the new-session dialog do not select a past conversation (#181)', async ({ page }) => {
  await freshSession(page)
  await page.evaluate(() => {
    ;(window as any).__mock.externalSessions = {
      supported: true,
      sessions: [
        { externalId: 'ext-0', tool: 'claude', title: 'past conversation', updatedAt: Date.now(), createdAt: null, branch: null, imported: false, importedAs: null },
      ],
    }
  })
  await page.evaluate(async () => {
    const m = (window as any).__mock
    for (const p of m.projectsList) await m.projects.setTrusted({ projectId: p.id, trusted: true })
  })
  await openSessionDialog(page, 'alpha')
  await expect(page.getByTestId('past-ext-0')).toBeVisible()
  await page.getByTestId('worktree-toggle').click()
  await page.getByTestId('worktree-branch-input').fill('feature/x')
  await page.getByTestId('worktree-branch-input').press('ArrowDown')
  await expect(page.getByTestId('past-new')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('past-ext-0')).not.toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('create-session-confirm').focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('past-ext-0')).toHaveAttribute('aria-pressed', 'true')
})

test('an Enter that ends an IME composition in the run dialog does not save the command (#181)', async ({ page }) => {
  await freshSession(page)
  await page.getByTestId('run-open').click()
  await page.getByTestId('run-add-input').fill('pnpm dev')
  await page.getByTestId('run-add-name').fill('데브 서')
  await page.getByTestId('run-add-name').evaluate((el) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })),
  )
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await expect(page.getByTestId('run-command-0')).toHaveCount(0)
  await page.getByTestId('run-add-name').fill('데브 서버')
  await page.getByTestId('run-add-name').press('Enter')
  await expect(page.getByTestId('run-command-0')).toContainText('데브 서버')
  await expect(page.getByTestId('run-command-1')).toHaveCount(0)
})

for (const [name, opener, testId] of [
  ['Settings', 'open-settings', 'settings'],
  ['the run dialog', 'run-open', 'run-menu'],
] as const)
  test(`the first time ${name} opens, it has the focus and hears Esc in the moment it is drawn`, async ({ page }) => {
    await freshSession(page)
    await pressWhenDrawn(page, testId, 'Escape')
    await page.getByTestId(opener).click()
    await expect.poll(() => heldFocusWhenPressed(page)).toBe(true)
    await expect(page.getByTestId(testId)).toHaveCount(0)
  })

test('even with the overlay open, Esc in the terminal beside it goes to the terminal, and Esc in the settings dialog above it goes to the dialog (#181)', async ({ page }) => {
  await freshSession(page)
  await page.getByTestId('evidence-tab-terminal').click()
  await page.getByTestId('terminal-add').click()
  const termId = await page.evaluate(() => [...(window as any).__mock.terminalState.byCwd.values()][0][0].id as string)
  await expect(page.getByTestId(`terminal-surface-${termId}`)).toBeVisible()
  await page.evaluate(() => (window as any).__store.getState().openFile('README.md'))
  await expect(page.getByTestId('overlay')).toBeVisible()

  await page.getByTestId(`terminal-surface-${termId}`).click()
  await page.keyboard.press('Escape')
  await expect
    .poll(() => page.evaluate(() => (window as any).__mock.terminalState.input.map((x: { data: string }) => x.data).join('')))
    .toContain('\x1b')
  await expect(page.getByTestId('overlay')).toBeVisible()

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await expect(page.getByTestId('settings')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings')).toHaveCount(0)
  await expect(page.getByTestId('overlay')).toBeVisible()
})

async function imeKey(page: Page, testId: string, key: string, shape: 'composing' | 'webkit') {
  await page.evaluate(
    async ({ testId, key, shape }) => {
      const el = document.querySelector(`[data-testid="${testId}"]`)
      if (el) {
        const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: shape === 'composing' })
        Object.defineProperty(e, 'keyCode', { value: 229 })
        el.dispatchEvent(e)
      }
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
    },
    { testId, key, shape },
  )
}

const shapes = ['composing', 'webkit'] as const

test('the Enter, arrows and Esc an input method uses in the command palette neither run nor close it (#181)', async ({ page }) => {
  await freshSession(page)
  await page.evaluate(() => (window as any).__store.getState().togglePalette())
  await page.getByTestId('palette-input').fill('settings')
  await expect(page.getByTestId('palette-item-action')).toBeVisible()

  for (const shape of shapes) {
    await imeKey(page, 'palette-input', 'ArrowDown', shape)
    await imeKey(page, 'palette-input', 'Enter', shape)
    await imeKey(page, 'palette-input', 'Escape', shape)
    await expect(page.getByTestId('command-palette')).toBeVisible()
    await expect(page.getByTestId('settings')).toHaveCount(0)
  }

  await page.getByTestId('palette-input').press('Enter')
  await expect(page.getByTestId('settings')).toBeVisible()
  await expect(page.getByTestId('command-palette')).toHaveCount(0)
})

test('the Enter and Esc an input method uses while renaming a session neither save nor revert the name (#181)', async ({ page }) => {
  const id = await freshSession(page)
  await page.getByTestId(`session-row-${id}`).dblclick()
  const input = `session-name-input-${id}`
  await page.getByTestId(input).fill('새 이')

  for (const shape of shapes) {
    await imeKey(page, input, 'Enter', shape)
    await imeKey(page, input, 'Escape', shape)
    await expect(page.getByTestId(input)).toBeVisible()
  }

  await page.getByTestId(input).fill('새 이름')
  await page.getByTestId(input).press('Enter')
  await expect(page.getByTestId(input)).toHaveCount(0)
  await expect(page.getByTestId(`session-row-${id}`)).toContainText('새 이름')
})

test('the Esc that cancels a composition in a dialog, the file viewer or settings does not close them (#181)', async ({ page }) => {
  await freshSession(page)
  await openSessionDialog(page, 'alpha')
  await page.getByTestId('worktree-toggle').click()
  await page.getByTestId('worktree-branch-input').fill('기능')
  for (const shape of shapes) {
    await imeKey(page, 'worktree-branch-input', 'Escape', shape)
    await expect(page.getByTestId('new-session-dialog')).toBeVisible()
  }
  await page.getByTestId('worktree-branch-input').press('Escape')
  await expect(page.getByTestId('new-session-dialog')).toHaveCount(0)

  await page.evaluate(() => (window as any).__store.getState().openFile('notes.txt'))
  await page.getByTestId('viewer-search').fill('검색')
  for (const shape of shapes) {
    await imeKey(page, 'viewer-search', 'Escape', shape)
    await expect(page.getByTestId('overlay')).toBeVisible()
  }
  await page.getByTestId('viewer-search').press('Escape')
  await expect(page.getByTestId('overlay')).toHaveCount(0)

  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await expect(page.getByTestId('settings')).toBeVisible()
  for (const shape of shapes) {
    await imeKey(page, 'settings', 'Escape', shape)
    await expect(page.getByTestId('settings')).toBeVisible()
  }
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings')).toHaveCount(0)
})
