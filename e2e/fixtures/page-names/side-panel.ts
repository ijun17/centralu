import { expect } from '@playwright/test'
import { newSession, setup } from '../panel.js'
import type { Scene } from './scene.js'

export const sidePanelScene: Scene = async (page, look) => {
  await setup(page)
  await page.evaluate(() => {
    const { gitState, fsState } = (window as any).__mock
    gitState.files = [
      { path: 'src/a.ts', staged: false, status: 'M' },
      { path: 'src/b.ts', staged: true, status: 'A' },
    ]
    gitState.diffs['src/a.ts'] = '@@ -1 +1 @@\n-old line\n+new line'
    gitState.commits = [{ sha: 'aaa1111', shortSha: 'aaa1111', subject: 'First commit', author: 'me', when: Date.now(), parents: [] }]
    gitState.branches = [{ name: 'main', current: true, remote: false }]
    fsState.entries[''] = [
      { name: 'dist', path: 'dist', isDir: true, ignored: true },
      { name: 'README.md', path: 'README.md', isDir: false, ignored: false },
    ]
    fsState.files['README.md'] = 'line one'
  })
  await newSession(page, 'alpha', 'claude', 'task')
  await page.getByTestId('evidence-file-src/a.ts').click()
  await expect(page.getByTestId('diff-view')).toContainText('new line')
  await look()
  await page.getByTestId('evidence-branch').click()
  await expect(page.getByTestId('branch-main')).toBeVisible()
  await page.getByTestId('evidence-tab-history').click()
  await expect(page.getByTestId('history-commit-aaa1111')).toBeVisible()
  await look()
  await page.getByTestId('evidence-tab-files').click()
  await page.getByTestId('file-README.md').click()
  await expect(page.getByTestId('code-viewer')).toBeVisible()
  await look()
  await page.getByTestId('evidence-tab-terminal').click()
  await expect(page.getByTestId('evidence-terminal')).toBeVisible()
  await look()
}
