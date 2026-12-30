import { expect, test } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'
import { openFolds } from './fixtures/folds.js'
import { screenshots } from './fixtures/screenshots.js'

const WHOLE = { folder: '디자인', file: '회의록 정리.md' }
const LETTERS = { folder: WHOLE.folder.normalize('NFD'), file: WHOLE.file.normalize('NFD') }

test('a Korean name stored as single letters is drawn as whole syllables, and opens by the name on the disk (#3436)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await page.evaluate(({ folder, file }) => {
    const m = (window as any).__mock
    m.fsState.entries[''] = [
      { name: folder, path: folder, isDir: true, ignored: false },
      { name: file, path: file, isDir: false, ignored: false },
    ]
    m.fsState.files[file] = 'line one'
    m.gitState.files = [{ path: file, staged: false, status: 'M' }]
  }, LETTERS)
  await page.evaluate(([sid, path]) => (window as any).__mock.requestApproval(sid, { kind: 'file_edit', path, change: 'edit', diffPreview: '+line' }), [id, LETTERS.file] as const)
  await page.evaluate(([sid, path]) => {
    const m = (window as any).__mock
    m.emit({ type: 'tool_call', sessionId: sid, callId: 'c1', summary: { tool: 'Read', title: path, paths: [path] } })
  }, [id, LETTERS.file] as const)

  const text = (testId: string) => page.getByTestId(testId).first().evaluate((el) => (el as HTMLElement).innerText)
  await openFolds(page)
  await expect(page.getByTestId('tool-card-title').first()).toBeVisible()
  await page.getByTestId('evidence-tab-files').click()
  await expect(page.getByTestId(`file-${LETTERS.file}`)).toBeVisible()
  await screenshots(page, 'korean-names')
  expect(await text(`file-${LETTERS.file}`)).toBe(WHOLE.file)
  expect(await text(`dir-${LETTERS.folder}`)).toBe(WHOLE.folder)
  expect(await text('approval-detail')).toContain(WHOLE.file)
  expect(await text('tool-card-title')).toBe(WHOLE.file)

  await page.getByTestId('evidence-tab-git').click()
  await expect(page.getByTestId(`evidence-file-${LETTERS.file}`)).toBeVisible()
  expect(await text(`evidence-file-${LETTERS.file}`)).toContain(WHOLE.file)

  await page.getByTestId('evidence-tab-files').click()
  await page.getByTestId(`file-${LETTERS.file}`).click()
  await expect(page.getByTestId('code-viewer')).toContainText('line one')
  expect(await text('viewer-path')).toBe(WHOLE.file)
})
