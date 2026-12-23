import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, injectApproval, emitEvent } from './fixtures/control.js'

async function changedRow(page: Page, project: string) {
  await page.getByTestId(`project-header-${project}`).hover()
  return page.getByTestId(`project-detail-changed-${project}`)
}

test('a finished turn moves the sidebar changed count, once per burst (#41)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'one')
  await newSession(page, 'alpha', 'two')

  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitStatusCalls = 0
    m.gitState.files = [
      { path: 'a.ts', staged: false, status: 'M' },
      { path: 'b.ts', staged: false, status: 'M' },
      { path: 'c.ts', staged: false, status: 'M' },
    ]
  })

  await page.evaluate(() => {
    const m = (window as any).__mock
    for (const s of [...m.heldSessions.values()] as any[]) m.emit({ type: 'turn_complete', sessionId: s.id })
  })

  await expect(page.getByTestId('mark-changed-alpha')).toHaveCount(0)
  await expect(await changedRow(page, 'alpha')).toContainText('3 uncommitted files')

  expect(await page.evaluate(() => (window as any).__mock.gitStatusCalls)).toBe(1)
})

test('granting a file edit refreshes the project count before the turn ends (#41)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await injectApproval(page, 0, { kind: 'file_edit', path: 'src/a.ts', diffPreview: '+one', multi: false })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
  })

  await page.getByTestId('approve-allow').click()
  await expect(await changedRow(page, 'alpha')).toContainText('1 uncommitted file')
})

test("Committing from the narrow panel still updates the sidebar's changed count (#49)", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [
      { path: 'src/a.ts', staged: true, status: 'M' },
      { path: 'src/b.ts', staged: false, status: 'M' },
    ]
  })
  await newSession(page, 'alpha', 'task')
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(await changedRow(page, 'alpha')).toContainText('2 uncommitted files')

  await page.getByTestId('evidence-commit-message').fill('commit from the panel')
  await page.getByTestId('evidence-commit').click()

  await expect(await changedRow(page, 'alpha')).toContainText('1 uncommitted file')
})

test('Staging and switching branches notify the sidebar too — push does not (#49)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
    m.gitState.branches = [
      { name: 'main', current: true, remote: false },
      { name: 'feature', current: false, remote: false },
    ]
  })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-git-full').click()

  await page.evaluate(() => ((window as any).__mock.gitStatusCalls = 0))
  await page.getByTestId('evidence-stage-all').click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.gitStatusCalls)).toBe(1)

  await page.getByTestId('evidence-push').click()
  await expect(page.getByTestId('toast')).toContainText('Pushed')
  expect(await page.evaluate(() => (window as any).__mock.gitStatusCalls)).toBe(1)

  await page.getByTestId('evidence-branch').click()
  await page.getByTestId('branch-feature').click()
  await expect(page.getByTestId('toast')).toContainText('Switched to feature')
  await expect.poll(() => page.evaluate(() => (window as any).__mock.gitStatusCalls)).toBe(2)
})

test('returning to the window re-reads every project (#41)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })

  await page.evaluate(() => {
    const store = (window as any).__store.getState()
    store.setAppFocused(false)
    ;(window as any).__mock.gitState.files = [
      { path: 'x.ts', staged: false, status: 'M' },
      { path: 'y.ts', staged: false, status: 'M' },
    ]
    store.setAppFocused(true)
  })

  await expect(await changedRow(page, 'alpha')).toContainText('2 uncommitted files')
  await expect(await changedRow(page, 'beta')).toContainText('2 uncommitted files')
})
