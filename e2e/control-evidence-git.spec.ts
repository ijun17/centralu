import { test, expect } from '@playwright/test'
import { copied, pressCopy, watchCopies } from './fixtures/clipboard.js'
import { setup, newSession } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'

test('Git: the diff gets the wide area; the list, staging and commit live in the sidebar (left column removed 2026-09-07)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [
      { path: 'src/a.ts', staged: false, status: 'M' },
      { path: 'src/new.ts', staged: false, status: '?' },
    ]
    m.gitState.diffs['src/a.ts'] = '@@ -1,2 +1,2 @@\n-old line\n+new line\n unchanged'
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('evidence-file-src/a.ts').click()
  await expect(page.getByTestId('diff-view')).toBeVisible()
  await expect(page.getByTestId('git-panel').locator('[data-testid^="git-file-"]')).toHaveCount(0)
  await expect(page.locator('[data-diff="add"]')).toContainText('new line')
  await expect(page.locator('[data-diff="del"]')).toContainText('old line')

  await page.getByTestId('evidence-stage-all').click()
  await page.getByTestId('evidence-commit-message').fill('test commit')
  await page.getByTestId('evidence-commit').click()
  await expect(page.getByTestId('toast')).toContainText('Committed')
  expect(await page.evaluate(() => (window as any).__mock.gitState.lastCommitMessage)).toBe('test commit')
})

test('Git panel: a commit or push still running can be cancelled (#1007)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: true, status: 'M' }]
    m.gitState.holdWrites = true
  })
  await newSession(page, 'alpha', 'task')

  await expect(page.getByTestId('evidence-git-cancel')).toHaveCount(0)
  await page.getByTestId('evidence-commit-message').fill('held commit')
  await page.getByTestId('evidence-commit').click()
  await expect(page.getByTestId('evidence-push')).toBeDisabled()
  await page.getByTestId('evidence-git-cancel').click()
  await expect(page.getByTestId('toast')).toContainText('Commit cancelled')
  await expect(page.getByTestId('evidence-git-cancel')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__mock.gitState.lastCommitMessage)).toBeUndefined()
  await expect(page.getByTestId('evidence-commit-message')).toHaveValue('held commit')

  await page.getByTestId('evidence-push').click()
  await page.getByTestId('evidence-git-cancel').click()
  await expect(page.getByTestId('toast')).toContainText('Push cancelled')
  await expect(page.getByTestId('evidence-push')).toBeEnabled()
  expect(await page.evaluate(() => (window as any).__mock.gitState.pushed)).toBe(false)
})

test('Git panel: a copied diff comes out exactly as that diff (#36)', async ({ page }) => {
  const diff =
    '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,3 @@\n-const old = 1\n+const next = 1\n   indented\n unchanged'
  await watchCopies(page)
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate((d) => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
    m.gitState.diffs['src/a.ts'] = d
  }, diff)
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-file-src/a.ts').click()
  await expect(page.getByTestId('diff-view')).toBeVisible()

  const rows = page.locator('[data-testid="diff-view"] [data-diff]')
  const first = (await rows.first().boundingBox())!
  const last = (await rows.last().boundingBox())!
  await page.mouse.move(first.x + 2, first.y + first.height / 2)
  await page.mouse.down()
  await page.mouse.move(last.x + last.width - 4, last.y + last.height / 2, { steps: 10 })
  await page.mouse.up()
  await pressCopy(page)

  expect(await copied(page)).toBe(diff)

  await expect(page.getByTestId('diff-view')).toContainText('--- a/src/a.ts')
})

test('Git panel: checking out with a dirty working tree is not blocked — the result is shown first', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.branches = [
      { name: 'main', current: true, remote: false },
      { name: 'feature/x', current: false, remote: false },
      { name: 'origin/main', current: false, remote: true },
    ]
    m.gitState.dirty = ['src/a.ts']
  })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-branch').click()
  await expect(page.getByTestId('branches-remote').getByTestId('branch-origin/main')).toBeVisible()
  await expect(page.getByTestId('branches-local').getByTestId('branch-feature/x')).toBeVisible()
  await page.getByTestId('branch-feature/x').click()

  await expect(page.getByTestId('checkout-warning')).toContainText('src/a.ts')
  await page.getByTestId('checkout-proceed').click()
  await expect(page.getByTestId('toast')).toContainText('Switched')
})

test('The Git tab is disabled when the project is not a git repository', async ({
  page,
}) => {
  await setup(page)
  await page.evaluate(async () => {
    const store = (window as any).__store
    const m = (window as any).__mock
    m.projects.add = async ({ path }: { path: string }) => ({
      id: 'p-nogit',
      path,
      name: 'nogit',
      defaultTool: 'claude',
      git: null,
      trusted: true,
    })
    await store.getState().addProject('/tmp/nogit')
  })
  await startSession(page, 'nogit')
  await expect(page.getByTestId('evidence-tab-git')).toBeDisabled()
  await expect(page.getByTestId('evidence-not-repo')).toBeVisible()
})

test('A permission denial is explained separately from "not a repository" (reflecting what was actually measured)', async ({
  page,
}) => {
  await setup(page)
  await page.evaluate(async () => {
    const m = (window as any).__mock
    m.projects.add = async ({ path }: { path: string }) => ({
      id: 'p-denied',
      path,
      name: 'denied',
      defaultTool: 'claude',
      git: { branch: '', changedFiles: 0, isRepo: true, denied: true },
    })
    await (window as any).__store.getState().addProject('/Users/me/Desktop/proj')
  })
  await expect(page.getByTestId('git-denied-denied')).toBeVisible()
  await page.getByTestId('project-header-denied').hover()
  await expect(page.getByTestId('git-denied')).toContainText('permission')
})

test('Evidence panel tabs: Git shows only changes, and History shows the graph in its own tab', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
    m.gitState.commits = [
      { sha: 'aaa111', shortSha: 'aaa111', subject: 'First commit', author: 'me', when: Date.now(), parents: [] },
      {
        sha: 'bbb222',
        shortSha: 'bbb222',
        subject: 'second',
        author: 'me',
        when: Date.now(),
        parents: ['a', 'b'],
      },
    ]
    m.fsState.entries[''] = [{ name: 'README.md', path: 'README.md', isDir: false, ignored: false }]
  })
  await newSession(page, 'alpha', 'task')

  await expect(page.getByTestId('evidence-git')).toBeVisible()
  await expect(page.getByTestId('evidence-file-src/a.ts')).toBeVisible()
  await expect(page.getByTestId('evidence-tree')).toHaveCount(0)

  await page.getByTestId('evidence-tab-history').click()
  await expect(page.getByTestId('history-commit-aaa111')).toContainText('First commit')
  await expect(page.getByTestId('history-commit-bbb222')).toContainText('merge')
  await expect(page.getByTestId('commit-graph-aaa111')).toBeVisible()

  await page.getByTestId('evidence-tab-files').click()
  await expect(page.getByTestId('file-README.md')).toBeVisible()
  await expect(page.getByTestId('evidence-git')).toBeHidden()

  const snap = await page.evaluate(() => (window as any).__mock.workspaceSnapshot)
  expect(snap?.panelLayout?.[0]?.active).toBe('files')
})

test('Clicking a commit in History opens it in the wide area', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.commits = [
      { sha: 'aaa111', shortSha: 'aaa111', subject: 'First commit', author: 'me', when: Date.now(), parents: [] },
    ]
    m.gitState.diffs['aaa111'] = '@@ -0,0 +1 @@\n+new line'
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-aaa111').click()
  await expect(page.getByTestId('overlay')).toBeVisible()
  await expect(page.getByTestId('diff-view')).toContainText('new line')
})

test('Staging and committing still work in a narrow panel', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [{ path: 'src/a.ts', staged: false, status: 'M' }]
  })
  await newSession(page, 'alpha', 'task')

  await page.getByTestId('evidence-commit-message').fill('commit from the panel')
  await expect(page.getByTestId('evidence-commit')).toBeDisabled()

  await page.getByTestId('evidence-stage-all').click()
  await page.getByTestId('evidence-commit').click()
  await expect(page.getByTestId('toast')).toContainText('Committed')
  expect(await page.evaluate(() => (window as any).__mock.gitState.lastCommitMessage)).toBe('commit from the panel')
})

test('The Git panel separates staged from changed and lets each file be staged individually', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.files = [
      { path: 'src/a.ts', staged: true, status: 'M' },
      { path: 'src/b.ts', staged: false, status: 'M' },
    ]
  })
  await newSession(page, 'alpha', 'task')

  await expect(page.getByTestId('evidence-group-staged')).toContainText('src/a.ts')
  await expect(page.getByTestId('evidence-group-changed')).toContainText('src/b.ts')

  await page.getByTestId('evidence-stage-src/b.ts').click({ force: true })
  await expect(page.getByTestId('evidence-group-changed')).toBeHidden()
  await expect(page.getByTestId('evidence-group-staged')).toContainText('src/b.ts')
})

test('Git history connects commits with lines', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.gitState.commits = [
      { sha: 'm', shortSha: 'mmmmmmm', subject: 'Merge', author: 'a', when: 0, parents: ['x', 'y'] },
      { sha: 'x', shortSha: 'xxxxxxx', subject: 'Trunk', author: 'a', when: 0, parents: ['z'] },
      { sha: 'y', shortSha: 'yyyyyyy', subject: 'Branch', author: 'a', when: 0, parents: ['z'] },
      { sha: 'z', shortSha: 'zzzzzzz', subject: 'Root', author: 'a', when: 0, parents: [] },
    ]
  })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('evidence-tab-history').click()

  const merge = page.getByTestId('commit-graph-mmmmmmm')
  await expect(merge).toBeVisible()
  expect(await merge.locator('path').count()).toBeGreaterThan(0)

  await expect(page.getByTestId('commit-graph-zzzzzzz')).toBeVisible()
})

test('Git tab: Push remains even when clean, the list re-reads on window return, and clicking opens the diff for the clicked group (#160)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await expect(page.getByTestId('evidence-clean')).toBeVisible()
  await expect(page.getByTestId('evidence-push')).toBeVisible()

  await page.evaluate(() => {
    const store = (window as any).__store.getState()
    store.setAppFocused(false)
    ;(window as any).__mock.gitState.files = [
      { path: 'a.ts', staged: true, status: 'M' },
      { path: 'a.ts', staged: false, status: 'M' },
    ]
    store.setAppFocused(true)
  })
  const changed = page.getByTestId('evidence-group-changed').getByTestId('evidence-file-a.ts')
  await expect(changed).toBeVisible()

  await changed.click()
  await expect
    .poll(() => page.evaluate(() => (window as any).__mock.gitDiffCalls.at(-1)))
    .toEqual({ path: 'a.ts', staged: false })
})
