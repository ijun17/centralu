import { expect, test, type Page } from '@playwright/test'
import { grantClipboard } from './fixtures/clipboard.js'
import { GIT_DIFF_MAX_CHARS } from '../packages/agent-host/src/dev-services/git.js'
import { newSession, setup } from './fixtures/control.js'

const HOST_DIFF_MAX_CHARS = GIT_DIFF_MAX_CHARS
const HOSTILE_DIFF_ROWS = Math.floor(HOST_DIFF_MAX_CHARS / 11)
const HOSTILE_LAST_ROW = `row-${String(HOSTILE_DIFF_ROWS - 1).padStart(5, '0')}`
const DIFF_TRUNCATED_MESSAGE = '…diff is too large; showing part of it. Open in your IDE to see the rest.'

function hostileDiff(): string {
  return Array.from({ length: HOSTILE_DIFF_ROWS }, (_, i) => `+row-${String(i).padStart(5, '0')}`).join('\n')
}

test('hostile fixture stays within the audit-input cap the host actually applies', () => {
  expect(hostileDiff().length).toBeLessThanOrEqual(HOST_DIFF_MAX_CHARS)
})

test('newline-dense working diff is virtualized without losing tail rows', async ({ page }) => {
  await grantClipboard(page)
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate((diff) => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.files = [{ path: 'src/bomb.ts', staged: false, status: 'M' }]
    mock.gitState.diffs['src/bomb.ts'] = diff
  }, hostileDiff())
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-file-src/bomb.ts').click()
  const diffView = page.getByTestId('diff-view')
  await expect(diffView).toBeVisible()
  await expect(diffView.getByTestId('diff-truncation')).toHaveCount(0)
  const mountedRows = page.locator('[data-testid="diff-view"] [data-diff]')
  await expect.poll(() => mountedRows.count()).toBeLessThan(200)

  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="diff-view"] .overflow-auto')
    if (!root) throw new Error('diff scroll root not found')
    root.scrollTop = root.scrollHeight
  })
  await expect(diffView).toContainText(HOSTILE_LAST_ROW)

  await diffView.locator('.overflow-auto').click({ position: { x: 100, y: 100 } })
  await page.keyboard.press('ControlOrMeta+a')
  const copied = await diffView.locator('.overflow-auto').evaluate((root) => {
    const clipboardData = new DataTransfer()
    root.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }))
    return clipboardData.getData('text/plain')
  })
  expect(copied).toBe(hostileDiff())
})

test('sticky current-file band follows the visible file while virtualized', async ({ page }) => {
  const first = Array.from({ length: 80 }, (_, i) => `+first-${String(i).padStart(2, '0')}`).join('\n')
  const second = Array.from({ length: 80 }, (_, i) => `+second-${String(i).padStart(2, '0')}`).join('\n')
  const diff = [
    'diff --git a/src/first.ts b/src/first.ts',
    first,
    'diff --git a/src/second.ts b/src/second.ts',
    second,
  ].join('\n')
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate((d) => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.files = [{ path: 'src/multi.ts', staged: false, status: 'M' }]
    mock.gitState.diffs['src/multi.ts'] = d
  }, diff)
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-file-src/multi.ts').click()
  await expect(page.getByTestId('diff-current-file-band')).toContainText('src/first.ts')
  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="diff-view"] .overflow-auto')
    if (!root) throw new Error('diff scroll root not found')
    root.scrollTop = 1_700
  })
  await expect(page.getByTestId('diff-current-file-band')).toContainText('src/second.ts')
  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="diff-view"] .overflow-auto')
    if (!root) throw new Error('diff scroll root not found')
    root.scrollTop = root.scrollHeight
  })
  await expect(page.getByTestId('diff-current-file-band')).toContainText('src/second.ts')
})

test('normal working diff renders completely without a truncation notice', async ({ page }) => {
  const diff = 'diff --git a/src/small.ts b/src/small.ts\n@@ -1,2 +1,2 @@\n-old()\n+next()\n unchanged'
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate((d) => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.files = [{ path: 'src/small.ts', staged: false, status: 'M' }]
    mock.gitState.diffs['src/small.ts'] = d
  }, diff)
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-file-src/small.ts').click()
  await expect(page.getByTestId('diff-view')).toContainText('next()')
  await expect(page.getByTestId('diff-current-file-band')).toContainText('src/small.ts')
  await expect(page.getByTestId('diff-truncation')).toHaveCount(0)
  await expect(page.locator('[data-testid="diff-view"] [data-diff]')).toHaveCount(5)
})

test('working diff cut at the host cap says so', async ({ page }) => {
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate(() => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.files = [{ path: 'src/huge.ts', staged: false, status: 'M' }]
    mock.gitState.diffs['src/huge.ts'] = '@@ -1 +1 @@\n-old()\n+next()'
    mock.gitState.truncated = ['src/huge.ts']
  })
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-file-src/huge.ts').click()
  await expect(page.getByTestId('diff-truncation')).toHaveText(DIFF_TRUNCATED_MESSAGE)
})

test('working diff opens IDE through host-resolved absolute handoff and reports resolve failures', async ({ page }) => {
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate(() => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.files = [{ path: 'src/small.ts', staged: false, status: 'M' }]
    mock.gitState.diffs['src/small.ts'] = '@@ -1 +1 @@\n-old()\n+next()'
  })
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-file-src/small.ts').click()
  await page.getByTestId('open-in-ide').click()
  await expect
    .poll(() => page.evaluate(() => window.__mock?.opened ?? []))
    .toEqual([{ path: '/mock-project/src/small.ts', line: 1 }])

  await page.evaluate(() => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.fs.resolve = async () => {
      throw new Error('resolve blocked')
    }
  })
  await page.getByTestId('open-in-ide').click()
  await expect(page.getByTestId('toast')).toContainText('Could not open in IDE: resolve blocked')
})

test('newline-dense commit diff is virtualized without a lossy row cap', async ({ page }) => {
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate((diff) => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.commits = [
      { sha: 'deadbee', shortSha: 'deadbee', subject: 'large commit', author: 'me', when: Date.now(), parents: [] },
    ]
    mock.gitState.diffs.deadbee = diff
  }, hostileDiff())
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-deadbee').click()
  const diffView = page.getByTestId('diff-view')
  await expect(diffView).toBeVisible()
  await expect(diffView.getByTestId('diff-truncation')).toHaveCount(0)
  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="diff-view"] .overflow-auto')
    if (!root) throw new Error('diff scroll root not found')
    root.scrollTop = root.scrollHeight
  })
  await expect(diffView).toContainText(HOSTILE_LAST_ROW)
})

test('commit diff cut at the host cap says so', async ({ page }) => {
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate(() => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.commits = [
      { sha: 'cafebab', shortSha: 'cafebab', subject: 'huge commit', author: 'me', when: Date.now(), parents: [] },
    ]
    mock.gitState.diffs.cafebab = '@@ -1 +1 @@\n-old()\n+next()'
    mock.gitState.truncated = ['cafebab']
  })
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-cafebab').click()
  await expect(page.getByTestId('diff-truncation')).toHaveText(DIFF_TRUNCATED_MESSAGE)
})

test('pressing ⌘A right after picking a file in the sidebar still copies the whole diff (#118)', async ({ page }) => {
  await grantClipboard(page)
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate((diff) => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.files = [{ path: 'src/bomb.ts', staged: false, status: 'M' }]
    mock.gitState.diffs['src/bomb.ts'] = diff
  }, hostileDiff())
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-file-src/bomb.ts').click()
  const diffView = page.getByTestId('diff-view')
  await expect(diffView).toBeVisible()
  await expect(diffView).toContainText('row-00000')

  await page.keyboard.press('ControlOrMeta+a')
  const copied = await diffView.locator('.overflow-auto').evaluate((root) => {
    const clipboardData = new DataTransfer()
    root.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }))
    return clipboardData.getData('text/plain')
  })
  expect(copied.split('\n').length).toBe(hostileDiff().split('\n').length)
  expect(copied).toBe(hostileDiff())
})

async function openWorkingDiff(page: Page, path: string, diff: string): Promise<void> {
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate(
    ([p, d]) => {
      const mock = window.__mock
      if (!mock) throw new Error('mock platform is required')
      mock.gitState.files = [{ path: p!, staged: false, status: 'M' }]
      mock.gitState.diffs[p!] = d!
    },
    [path, diff],
  )
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })
  await page.getByTestId(`evidence-file-${path}`).click()
  await expect(page.getByTestId('diff-view')).toBeVisible()
}

const MINIFIED_DIFF = [
  'diff --git a/src/min.js b/src/min.js',
  '@@ -1 +1 @@',
  `-${'a'.repeat(4_000)}`,
  `+${'b'.repeat(4_000)}`,
].join('\n')

test('the file band and row backgrounds still cover the visible width after scrolling horizontally', async ({ page }) => {
  await openWorkingDiff(page, 'src/min.js', MINIFIED_DIFF)
  await expect(page.getByTestId('diff-current-file-band')).toContainText('src/min.js')

  const seen = await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="diff-view"] .overflow-auto')
    if (!root) throw new Error('diff scroll root not found')
    root.scrollLeft = 1_500
    const band = document.querySelector('[data-testid="diff-current-file-band"]')
    const row = document.querySelector('[data-diff="add"]')
    if (!band || !row) throw new Error('band or row not mounted')
    const r = root.getBoundingClientRect()
    const b = band.getBoundingClientRect()
    const w = row.getBoundingClientRect()
    return {
      scrollLeft: root.scrollLeft,
      band: { left: b.left - r.left, right: b.right - r.right },
      row: { left: w.left - r.left, right: w.right - r.right },
    }
  })

  expect(seen.scrollLeft).toBe(1_500)
  expect(seen.band.left).toBeGreaterThanOrEqual(-1)
  expect(seen.band.right).toBeGreaterThanOrEqual(-1)
  expect(seen.row.left).toBeLessThanOrEqual(1)
  expect(seen.row.right).toBeGreaterThanOrEqual(-1)
})

test('a one-space difference in indentation is still one space on screen', async ({ page }) => {
  const diff = [
    'diff --git a/src/indent.ts b/src/indent.ts',
    '@@ -1,2 +1,2 @@',
    `+${' '.repeat(9)}same()`,
    `+${' '.repeat(8)}same()`,
  ].join('\n')
  await openWorkingDiff(page, 'src/indent.ts', diff)

  const lefts = await page.evaluate(() =>
    [2, 3].map((line) => {
      const code = document.querySelector(`[data-line="${line}"] [data-code]`)
      const text = code?.firstChild
      if (!text) throw new Error(`row ${line} has no code text`)
      const range = document.createRange()
      range.setStart(text, (text.textContent ?? '').length - 'same()'.length)
      range.setEnd(text, (text.textContent ?? '').length)
      return range.getBoundingClientRect().left
    }),
  )

  expect(lefts[0]! - lefts[1]!).toBeGreaterThan(3)
})

test('the file name appears only once in the accessibility tree', async ({ page }) => {
  await openWorkingDiff(page, 'src/min.js', MINIFIED_DIFF)
  await expect(page.getByTestId('diff-current-file-band')).toContainText('src/min.js')
  await expect(page.getByTestId('diff-file-band')).toBeVisible()

  const snapshot = await page.getByTestId('diff-view').ariaSnapshot()
  expect(snapshot.split('src/min.js').length - 1).toBe(2)
})

test('the scroll pane is a named region and is reachable by Tab', async ({ page }) => {
  await openWorkingDiff(page, 'src/min.js', MINIFIED_DIFF)

  await page.getByTestId('open-in-ide').focus()
  await page.keyboard.press('Tab')
  const focused = await page.evaluate(() => {
    const el = document.activeElement
    return {
      isScroller: el === document.querySelector('[data-testid="diff-view"] .overflow-auto'),
      role: el?.getAttribute('role') ?? null,
      label: el?.getAttribute('aria-label') ?? null,
    }
  })
  expect(focused.isScroller).toBe(true)
  expect(focused.role).toBe('region')
  expect(focused.label).toBe('Diff')
})

test('copying a truncated diff with ⌘A does not mix the notice into the clipboard', async ({ page }) => {
  await grantClipboard(page)
  const diff = 'diff --git a/src/huge.ts b/src/huge.ts\n@@ -1 +1 @@\n-old()\n+next()'
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate((d) => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.files = [{ path: 'src/huge.ts', staged: false, status: 'M' }]
    mock.gitState.diffs['src/huge.ts'] = d
    mock.gitState.truncated = ['src/huge.ts']
  }, diff)
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-file-src/huge.ts').click()
  await expect(page.getByTestId('diff-truncation')).toHaveText(DIFF_TRUNCATED_MESSAGE)

  const diffView = page.getByTestId('diff-view')
  await page.keyboard.press('ControlOrMeta+a')
  const copied = await diffView.locator('.overflow-auto').evaluate((root) => {
    const clipboardData = new DataTransfer()
    root.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }))
    return clipboardData.getData('text/plain')
  })
  expect(copied).toBe(diff)
})

async function topRowBelowBand(page: Page, after: number): Promise<number> {
  const measure = () =>
    page.locator('[data-testid="diff-view"] .overflow-auto').evaluate((root) => {
      const band = root.querySelector('[data-testid="diff-current-file-band"]')
      const top = (band ?? root).getBoundingClientRect().bottom
      const rows = [...root.querySelectorAll<HTMLElement>('[data-line]')].filter((r) => r.getBoundingClientRect().bottom > top + 0.5).map((r) => Number(r.dataset.line))
      return rows.length === 0 ? 0 : Math.min(...rows)
    })
  await expect.poll(measure).toBeGreaterThan(after)
  return measure()
}

test('the IDE opens at the line currently being viewed', async ({ page }) => {
  const body = Array.from({ length: 400 }, (_, i) => `+line-${String(i).padStart(3, '0')}`).join('\n')
  const diff = ['diff --git a/src/long.ts b/src/long.ts', '@@ -0,0 +1,400 @@', body].join('\n')
  await openWorkingDiff(page, 'src/long.ts', diff)

  const scrollRoot = page.locator('[data-testid="diff-view"] .overflow-auto')
  await expect.poll(() => scrollRoot.evaluate((root) => root.scrollHeight - root.clientHeight)).toBeGreaterThan(2_000)
  await scrollRoot.evaluate((root) => {
    root.scrollTop = 2_000
  })
  const topRow = await topRowBelowBand(page, 50)

  await page.getByTestId('open-in-ide').click()
  await expect
    .poll(() => page.evaluate(() => window.__mock?.opened ?? []))
    .toEqual([{ path: '/mock-project/src/long.ts', line: topRow - 1 }])
})

test('Open in IDE also opens the file and line currently being viewed in a commit diff', async ({ page }) => {
  const rows = (name: string) =>
    Array.from({ length: 80 }, (_, i) => `+${name}-${String(i).padStart(2, '0')}`).join('\n')
  const diff = [
    'diff --git a/src/first.ts b/src/first.ts',
    '@@ -0,0 +1,80 @@',
    rows('first'),
    'diff --git a/src/second.ts b/src/second.ts',
    '@@ -0,0 +1,80 @@',
    rows('second'),
  ].join('\n')
  await setup(page, { projects: ['/tmp/security-diff'] })
  await page.evaluate((d) => {
    const mock = window.__mock
    if (!mock) throw new Error('mock platform is required')
    mock.gitState.commits = [
      { sha: 'deadbee', shortSha: 'deadbee', subject: 'two files', author: 'me', when: Date.now(), parents: [] },
    ]
    mock.gitState.diffs.deadbee = d
  }, diff)
  await newSession(page, 'security-diff', 'inspect diff', { tool: 'claude' })

  await page.getByTestId('evidence-tab-history').click()
  await page.getByTestId('history-commit-deadbee').click()
  await expect(page.getByTestId('diff-view')).toContainText('first-00')

  await page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-testid="diff-view"] .overflow-auto')
    if (!root) throw new Error('diff scroll root not found')
    root.scrollTop = 1_700
  })
  await expect(page.getByTestId('diff-current-file-band')).toContainText('src/second.ts')

  const topRow = await topRowBelowBand(page, 83)

  await page.getByTestId('open-in-ide').click()
  await expect
    .poll(() => page.evaluate(() => window.__mock?.opened ?? []))
    .toEqual([{ path: '/mock-project/src/second.ts', line: topRow - 83 }])
})
