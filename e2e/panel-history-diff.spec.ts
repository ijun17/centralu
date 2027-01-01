import { expect, test, type Page } from '@playwright/test'
import { setup as firstRun } from './fixtures/control.js'
import { setup, newSession } from './fixtures/panel.js'
import { startSession } from './fixtures/new-session.js'


async function seedCommits(
  page: Page,
  list: { sha: string; subject: string; author: string; daysAgo: number }[],
) {
  await page.evaluate((rows: typeof list) => {
    ;(window as never as { __mock: any }).__mock.gitState.commits = rows.map((r) => ({
      sha: r.sha,
      shortSha: r.sha.slice(0, 7),
      subject: r.subject,
      author: r.author,
      when: Date.now() - r.daysAgo * 86_400_000,
      parents: [],
    }))
  }, list)
}

test('history is a tab next to git, showing the short hash together with how long ago', async ({ page }) => {
  await setup(page)
  await seedCommits(page, [
    { sha: 'aaa1111', subject: 'First commit', author: 'me', daysAgo: 0 },
    { sha: 'bbb2222', subject: 'second', author: 'me', daysAgo: 3 },
  ])
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-tab-history').click()
  await expect(page.getByTestId('evidence-history')).toBeVisible()
  await expect(page.getByTestId('history-commit-aaa1111')).toContainText('First commit')
  await expect(page.getByTestId('history-commit-aaa1111')).toContainText('aaa1111')
  await expect(page.getByTestId('history-commit-bbb2222')).toContainText('3d ago')

  const snap = await page.evaluate(() => (window as never as { __mock: any }).__mock.workspaceSnapshot)
  expect(snap?.panelLayout?.[0]?.active).toBe('history')
})

test('a single-author repository does not repeat the name, but shows it once there are several authors', async ({ page }) => {
  await setup(page)
  await seedCommits(page, [
    { sha: 'aaa1111', subject: 'solo work', author: 'me', daysAgo: 1 },
    { sha: 'bbb2222', subject: 'that too, alone', author: 'me', daysAgo: 2 },
  ])
  await newSession(page, 'alpha', 'claude', 'task')
  await page.getByTestId('evidence-tab-history').click()
  await expect(page.getByTestId('history-commit-aaa1111')).toContainText('1d ago')
  await expect(page.getByTestId('history-commit-aaa1111')).not.toContainText('me')

  await seedCommits(page, [
    { sha: 'aaa1111', subject: 'what I did', author: 'me', daysAgo: 1 },
    { sha: 'bbb2222', subject: 'what you did', author: 'you', daysAgo: 2 },
  ])
  await page.getByTestId('evidence-tab-files').click()
  await page.getByTestId('evidence-tab-history').click()
  await expect(page.getByTestId('history-commit-bbb2222')).toContainText('you')
})

test('clicking a commit opens its diff in the wide view', async ({ page }) => {
  await setup(page)
  await seedCommits(page, [{ sha: 'aaa1111', subject: 'First commit', author: 'me', daysAgo: 0 }])
  await page.evaluate(() => {
    ;(window as never as { __mock: any }).__mock.gitState.diffs['aaa1111'] = '@@ -0,0 +1 @@\n+new line'
  })
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-aaa1111').click()
  await expect(page.getByTestId('overlay')).toBeVisible()
  await expect(page.getByTestId('diff-view')).toContainText('new line')
})

test('the list cuts off at 100, and the screen says so', async ({ page }) => {
  await setup(page)
  await seedCommits(
    page,
    Array.from({ length: 130 }, (_, i) => ({
      sha: `c${String(i).padStart(6, '0')}`,
      subject: `commit ${i}`,
      author: 'me',
      daysAgo: i,
    })),
  )
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-tab-history').click()
  await expect(page.locator('[data-testid^="history-commit-"]')).toHaveCount(100)
  await expect(page.getByTestId('evidence-history-cap')).toContainText('Newest 100 commits')
})

test('below the cap, it does not mention being cut off at all', async ({ page }) => {
  await setup(page)
  await seedCommits(
    page,
    Array.from({ length: 12 }, (_, i) => ({
      sha: `c${String(i).padStart(6, '0')}`,
      subject: `commit ${i}`,
      author: 'me',
      daysAgo: i,
    })),
  )
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-tab-history').click()
  await expect(page.locator('[data-testid^="history-commit-"]')).toHaveCount(12)
  await expect(page.getByTestId('evidence-history-cap')).toBeHidden()
})

test('a new file shows A and a deleted file shows D', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.gitState.files = [
      { path: 'src/new.ts', staged: false, status: '?' },
      { path: 'src/gone.ts', staged: false, status: 'D' },
      { path: 'src/old.ts', staged: false, status: 'M' },
    ]
  })
  await newSession(page, 'alpha', 'claude', 'task')

  const mark = async (path: string) =>
    page.getByTestId(`evidence-file-${path}`).locator('span').first().textContent()
  expect(await mark('src/new.ts')).toBe('A')
  expect(await mark('src/gone.ts')).toBe('D')
  expect(await mark('src/old.ts')).toBe('M')
})

test('the diff follows even a second file click — the list is not covered, so it stays clickable', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.gitState.files = [
      { path: 'src/a.ts', staged: false, status: 'M' },
      { path: 'src/b.ts', staged: false, status: 'M' },
    ]
    m.gitState.diffs['src/a.ts'] = '@@ -1 +1 @@\n+line from the first file'
    m.gitState.diffs['src/b.ts'] = '@@ -1 +1 @@\n+line from the second file'
  })
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-file-src/a.ts').click()
  await expect(page.getByTestId('diff-view')).toContainText('line from the first file')

  await page.getByTestId('evidence-file-src/b.ts').click()
  await expect(page.getByTestId('diff-view')).toContainText('line from the second file')
  await expect(page.getByTestId('diff-view')).not.toContainText('line from the first file')
})

test('a file picked from the wide list is not reverted by a list refresh', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.gitState.files = [
      { path: 'src/a.ts', staged: false, status: 'M' },
      { path: 'src/b.ts', staged: false, status: 'M' },
    ]
    m.gitState.diffs['src/a.ts'] = '@@ -1 +1 @@\n+line from the first file'
    m.gitState.diffs['src/b.ts'] = '@@ -1 +1 @@\n+line from the second file'
  })
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-file-src/a.ts').click()
  await expect(page.getByTestId('diff-view')).toContainText('line from the first file')

  await page.getByTestId('evidence-file-src/b.ts').click()
  await expect(page.getByTestId('diff-view')).toContainText('line from the second file')
  await page.getByTestId('evidence-stage-all').click()
  await expect(page.getByTestId('evidence-unstage-all')).toBeVisible()
  await expect(page.getByTestId('diff-view')).toContainText('line from the second file')
})

test('clicking the same file again still opens it — even after switching to a different tab', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
    m.gitState.diffs['src/a.ts'] = '@@ -1 +1 @@\n+line from the first file'
  })
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-file-src/a.ts').click()
  await expect(page.getByTestId('diff-view')).toContainText('line from the first file')

  await page.getByTestId('evidence-branch').click()
  await expect(page.getByTestId('git-branches')).toBeVisible()

  await page.getByTestId('evidence-file-src/a.ts').click()
  await expect(page.getByTestId('diff-view')).toContainText('line from the first file')
  await expect(page.getByTestId('git-branches')).toBeHidden()
})

test('the commit screen draws the commit picked last, even when an earlier one answers later', async ({ page }) => {
  await setup(page)
  await seedCommits(page, [
    { sha: 'aaa1111', subject: 'first', author: 'me', daysAgo: 1 },
    { sha: 'bbb2222', subject: 'second', author: 'me', daysAgo: 0 },
  ])
  await page.evaluate(() => {
    const w = window as never as { __mock: any; __slowDone?: boolean }
    w.__mock.gitState.diffs['aaa1111'] = ['@@ -1 +1 @@', '+diff of the slow commit'].join('\n')
    w.__mock.gitState.diffs['bbb2222'] = ['@@ -1 +1 @@', '+diff of the quick commit'].join('\n')
    const git = w.__mock.git
    const real = git.commitDetail
    git.commitDetail = async ({ projectId, sha }: { projectId: string; sha: string }) => {
      const answer = await real({ projectId, sha })
      if (sha === 'aaa1111') {
        await new Promise((r) => setTimeout(r, 600))
        w.__slowDone = true
      }
      return answer
    }
  })
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-aaa1111').click()
  await expect(page.getByTestId('git-panel')).toBeVisible()
  await page.getByTestId('history-commit-bbb2222').click()
  await expect(page.getByTestId('diff-view')).toContainText('diff of the quick commit')
  await page.waitForFunction(() => (window as never as { __slowDone?: boolean }).__slowDone === true)
  await page.evaluate(() => new Promise((r) => setTimeout(r, 100)))

  await expect(page.getByTestId('diff-view')).toContainText('diff of the quick commit')
  await expect(page.getByTestId('diff-view')).not.toContainText('diff of the slow commit')
})

test('a file-name band appears at every file boundary of a commit diff', async ({ page }) => {
  await setup(page)
  await seedCommits(page, [{ sha: 'aaa1111', subject: 'commit touching two files', author: 'me', daysAgo: 0 }])
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.gitState.diffs['aaa1111'] = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1 +1 @@',
      '+first file line',
      'diff --git a/src/b.ts b/src/b.ts',
      '--- a/src/b.ts',
      '+++ b/src/b.ts',
      '@@ -1 +1 @@',
      '+second file line',
    ].join('\n')
  })
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-aaa1111').click()
  await expect(page.getByTestId('diff-view')).toContainText('first file line')

  const bands = page.getByTestId('diff-file-band')
  await expect(bands).toHaveCount(2)
  await expect(bands.nth(0)).toHaveText('src/a.ts')
  await expect(bands.nth(1)).toHaveText('src/b.ts')
})

test('a commit also opens from the second click onward — the list stays, so it stays clickable', async ({ page }) => {
  await setup(page)
  await seedCommits(page, [
    { sha: 'aaa1111', subject: 'First commit', author: 'me', daysAgo: 0 },
    { sha: 'bbb2222', subject: 'second', author: 'me', daysAgo: 1 },
  ])
  await page.evaluate(() => {
    const m = (window as never as { __mock: any }).__mock
    m.gitState.diffs['aaa1111'] = '@@ -0,0 +1 @@\n+line from the first commit'
    m.gitState.diffs['bbb2222'] = '@@ -0,0 +1 @@\n+line from the second commit'
  })
  await newSession(page, 'alpha', 'claude', 'task')

  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-aaa1111').click()
  await expect(page.getByTestId('diff-view')).toContainText('line from the first commit')

  await page.getByTestId('history-commit-bbb2222').click()
  await expect(page.getByTestId('diff-view')).toContainText('line from the second commit')
  await expect(page.getByTestId('diff-view')).not.toContainText('line from the first commit')
})

test('when there is no git repository, the history tab is disabled just like the git tab', async ({ page }) => {
  await firstRun(page)
  await page.evaluate(async () => {
    const store = (window as never as { __store: any }).__store
    const m = (window as never as { __mock: any }).__mock
    m.projects.add = async ({ path }: { path: string }) => ({
      id: 'p-nogit',
      path,
      name: 'nogit',
      defaultTool: 'claude',
      commands: [],
      git: null,
      trusted: true,
    })
    await store.getState().addProject('/tmp/nogit')
  })
  await startSession(page, 'nogit')

  await expect(page.getByTestId('evidence-tab-git')).toBeDisabled()
  await expect(page.getByTestId('evidence-tab-history')).toBeDisabled()
  await expect(page.getByTestId('evidence-not-repo')).toBeVisible()
})
