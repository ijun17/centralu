import { expect, test } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'

test('a partly staged file counts once, the same in the sidebar and the panel, and the rail carries no count', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await newSession(page, 'alpha')
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [
      { path: 'a.ts', staged: true, status: 'M' },
      { path: 'a.ts', staged: false, status: 'M' },
      { path: 'b.ts', staged: false, status: 'M' },
    ]
    for (const s of [...m.heldSessions.values()] as any[]) m.emit({ type: 'turn_complete', sessionId: s.id })
  })

  await expect(page.getByTestId('evidence-git').getByText('a.ts')).toHaveCount(2)
  await expect(page.getByTestId('evidence-change-count')).toHaveText('2')
  await page.getByTestId('project-header-alpha').hover()
  await expect(page.getByTestId('project-detail-changed-alpha')).toContainText('2 uncommitted files')
  await expect(page.getByTestId('mark-changed-alpha')).toHaveCount(0)

  await page.getByTestId('evidence-close').click()
  await expect(page.getByTestId('evidence-rail')).toBeVisible()
  await expect(page.getByTestId('evidence-rail')).toHaveText('')
  await expect(page.getByTestId('evidence-rail-count')).toHaveCount(0)
  await page.getByTestId('project-header-alpha').hover()
  await expect(page.getByTestId('project-detail-changed-alpha')).toContainText('2 uncommitted files')
  await expect(page.getByTestId('mark-changed-alpha')).toHaveCount(0)
})
