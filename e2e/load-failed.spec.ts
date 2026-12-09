import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'
import { openSessionDialog } from './fixtures/new-session.js'
import { openMock } from './fixtures/mock-page.js'

/**
 * A list read when its screen shows says so when the read fails (#850 item 8, `useLoad`). It used to draw the failure
 * as an empty list: "No changes", "No commits yet", "No saved rules", when the host had not answered at all. Retry
 * reads again, and the list appears once the host answers.
 */

/** Makes one port call fail until the returned function is called */
async function failing(page: Page, port: 'git' | 'rules' | 'agents', method: string, message: string): Promise<() => Promise<void>> {
  await page.evaluate(
    ([port, method, message]) => {
      const target = (window as any).__mock[port]
      target[`__real_${method}`] = target[method]
      target[method] = () => Promise.reject(new Error(message))
    },
    [port, method, message] as const,
  )
  return () =>
    page.evaluate(
      ([port, method]) => {
        const target = (window as any).__mock[port]
        target[method] = target[`__real_${method}`]
      },
      [port, method] as const,
    )
}

test('the evidence panel says a failed read of the changes failed, not that there are none', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await page.evaluate(() => {
    ;(window as any).__mock.gitState.files = [{ path: 'a.ts', staged: false, status: 'M' }]
  })
  const heal = await failing(page, 'git', 'status', 'git did not answer')
  await newSession(page, 'alpha')

  await expect(page.getByTestId('evidence-git-failed')).toContainText('git did not answer')
  await expect(page.getByTestId('evidence-clean')).toHaveCount(0)

  await heal()
  await page.getByTestId('evidence-git-failed-retry').click()
  await expect(page.getByTestId('evidence-git-failed')).toHaveCount(0)
  await expect(page.getByTestId('evidence-change-count')).toHaveText('1')
})

test('the history tab says a failed read of the commits failed, not that there are none', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const heal = await failing(page, 'git', 'log', 'git log did not answer')
  await newSession(page, 'alpha')
  await page.getByTestId('evidence-tab-history').click()

  await expect(page.getByTestId('evidence-history-failed')).toContainText('git log did not answer')
  await expect(page.getByTestId('evidence-history-empty')).toHaveCount(0)

  await heal()
  await page.getByTestId('evidence-history-failed-retry').click()
  await expect(page.getByTestId('evidence-history-empty')).toBeVisible()
})

test('settings say a failed read of the always-allow rules failed, not that there are none', async ({ page }) => {
  await setup(page, [])
  const heal = await failing(page, 'rules', 'list', 'rules did not answer')
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-permissions').click()

  await expect(page.getByTestId('rules-failed')).toContainText('rules did not answer')
  await expect(page.getByTestId('rules-empty')).toHaveCount(0)

  await heal()
  await page.getByTestId('rules-failed-retry').click()
  await expect(page.getByTestId('rules-empty')).toBeVisible()
})

test('a refresh of the changes that fails keeps the last list, with the error beside it', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await page.evaluate(() => {
    ;(window as any).__mock.gitState.files = [{ path: 'a.ts', staged: false, status: 'M' }]
  })
  await newSession(page, 'alpha')
  await expect(page.getByTestId('evidence-change-count')).toHaveText('1')

  await failing(page, 'git', 'status', 'git did not answer')
  // A turn's end reads the list again
  await page.evaluate(() => {
    const m = (window as any).__mock
    for (const s of [...m.sessions.values()] as any[]) m.emit({ type: 'turn_complete', sessionId: s.id })
  })
  await expect(page.getByTestId('evidence-git-failed')).toContainText('git did not answer')
  await expect(page.getByTestId('evidence-git').getByText('a.ts')).toBeVisible()
})

test('the intro says a failed tool check failed, not that no tool is ready', async ({ page }) => {
  await openMock(page)
  await expect(page.getByTestId('intro-card-claude')).toBeVisible()
  const heal = await failing(page, 'agents', 'detect', 'detect did not answer')
  await page.getByTestId('redetect').click()

  await expect(page.getByTestId('intro-detect-failed')).toContainText('detect did not answer')
  await expect(page.getByTestId('intro-blocked')).toHaveCount(0)
  // The last answer stays: a card that was ready is still there to pick
  await expect(page.getByTestId('intro-card-claude')).toBeEnabled()

  await heal()
  await page.getByTestId('redetect').click()
  await expect(page.getByTestId('intro-detect-failed')).toHaveCount(0)
})

test('the new session dialog says a failed tool check failed, and does not call the tool missing', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  const heal = await failing(page, 'agents', 'detect', 'detect did not answer')
  // The menu's New session starts at once (owner, 2026-10-18); the dialog is the palette's, opened here directly
  await openSessionDialog(page, 'alpha')

  await expect(page.getByTestId('tool-detect-failed')).toContainText('detect did not answer')
  await expect(page.getByTestId('tool-blocked')).toHaveCount(0)
  await expect(page.getByTestId('create-session-confirm')).toBeEnabled()

  await heal()
  await page.getByTestId('tool-detect-failed-retry').click()
  await expect(page.getByTestId('tool-detect-failed')).toHaveCount(0)
})

test('the branches view says a failed read of the branches failed, not that there are none', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await page.evaluate(() => {
    ;(window as any).__mock.gitState.branches = [{ name: 'main', current: true, remote: false }]
  })
  await newSession(page, 'alpha')
  const heal = await failing(page, 'git', 'branches', 'git branch did not answer')
  await page.getByTestId('evidence-branch').click()

  await expect(page.getByTestId('git-branches-failed')).toContainText('git branch did not answer')
  await expect(page.getByTestId('branches-local')).toHaveCount(0)

  await heal()
  await page.getByTestId('git-branches-failed-retry').click()
  await expect(page.getByTestId('git-branches-failed')).toHaveCount(0)
  await expect(page.getByTestId('branches-local').getByTestId('branch-main')).toBeVisible()
})

test('a commit whose read fails says so, rather than asking to pick the commit just picked', async ({ page }) => {
  await setup(page, ['/tmp/alpha'])
  await page.evaluate(() => {
    ;(window as any).__mock.gitState.commits = [
      { sha: 'aaa111', shortSha: 'aaa111', subject: 'First commit', author: 'me', when: Date.now(), parents: [] },
    ]
  })
  await newSession(page, 'alpha')
  await failing(page, 'git', 'commitDetail', 'git show did not answer')
  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-aaa111').click()

  await expect(page.getByTestId('diff-failed')).toContainText('Could not read the commit: git show did not answer')
  // Not the empty hint that asks for the commit just picked
  await expect(page.getByTestId('diff-empty')).toHaveCount(0)
})
