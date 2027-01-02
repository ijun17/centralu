import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'
import { comeBack } from './fixtures/mail-lines.js'

async function composeStep(page: Page, value: string, opts: { start?: boolean } = {}) {
  await page.evaluate(
    async ({ value, start }: { value: string; start: boolean }) => {
      const el = document.querySelector('[data-testid="prompt-input"]') as HTMLTextAreaElement
      if (start) el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setValue.call(el, value)
      el.selectionStart = el.selectionEnd = value.length
      el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, data: value.slice(-1) }))
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
    },
    { value, start: !!opts.start },
  )
}

async function endComposition(page: Page, data: string) {
  await page.evaluate(async (data: string) => {
    const el = document.querySelector('[data-testid="prompt-input"]') as HTMLTextAreaElement
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data }))
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
  }, data)
}

async function fileSearches(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as never as { __searches: string[] }).__searches)
}

async function recordFileSearches(page: Page) {
  await page.evaluate(() => {
    const w = window as never as { __mock: any; __searches: string[] }
    w.__searches = []
    w.__mock.fsState.entries[''] = [{ name: '한글문서.md', path: '한글문서.md', isDir: false, ignored: false }]
    const real = w.__mock.files.search.bind(w.__mock.files)
    w.__mock.files.search = async ({ projectId, query, limit }: { projectId: string; query: string; limit?: number }) => {
      w.__searches.push(query)
      return real({ projectId, query, limit })
    }
  })
}

test('a syllable still being formed is not a file query', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task', { tool: 'claude' })
  await recordFileSearches(page)

  await page.getByTestId('prompt-input').click()
  await page.getByTestId('prompt-input').pressSequentially('@')
  await expect(page.getByTestId('autocomplete')).toBeVisible()
  expect(await fileSearches(page)).toEqual([''])

  await composeStep(page, '@ㅎ', { start: true })
  await composeStep(page, '@하')
  await composeStep(page, '@한')

  await expect(page.getByTestId('prompt-input')).toHaveValue('@한')
  expect(await fileSearches(page)).toEqual([''])
  await expect(page.getByTestId('autocomplete')).toBeHidden()

  await endComposition(page, '한')
  await expect(page.getByTestId('autocomplete')).toBeVisible()
  await expect(page.getByTestId('autocomplete-item-0')).toContainText('한글문서.md')
  expect(await fileSearches(page)).toEqual(['', '한'])
})

test('the Enter that finishes a syllable does not send the message', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task', { tool: 'claude' })
  await page.getByTestId('prompt-input').click()

  await composeStep(page, '안', { start: true })
  await composeStep(page, '안녕')

  await page.evaluate(async () => {
    const el = document.querySelector('[data-testid="prompt-input"]') as HTMLTextAreaElement
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
  })

  await expect(page.getByTestId('prompt-input')).toHaveValue('안녕')

  await endComposition(page, '녕')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('prompt-input')).toHaveValue('')
  await expect(page.getByTestId('msg-user').last()).toContainText('안녕')
})

test('words that come back while a syllable is being formed wait until it is whole, and the caret stays behind it (#3605)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'task', { tool: 'claude' })
  const input = page.getByTestId('prompt-input')
  await input.click()
  await page.keyboard.insertText('가 ')
  await composeStep(page, '가 ㅎ', { start: true })
  await composeStep(page, '가 하')
  await comeBack(page, sid, 'lost')
  await composeStep(page, '가 한')
  await expect(input).toHaveValue('가 한')
  await endComposition(page, '한')
  await expect(input).toHaveValue('lost\n가 한')
  await page.keyboard.insertText('글')
  await expect(input).toHaveValue('lost\n가 한글')
})

test('words that come back do not cut off a syllable the input method is forming (#3605)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets a test drive an input method')
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'task', { tool: 'claude' })
  const input = page.getByTestId('prompt-input')
  const cdp = await page.context().newCDPSession(page)
  const form = (text: string) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  await input.click()
  await input.evaluate((el) => {
    const w = window as never as { __ends: string[] }
    w.__ends = []
    el.addEventListener('compositionend', (e) => w.__ends.push((e as CompositionEvent).data))
  })
  await page.keyboard.insertText('가 ')
  await form('ㅎ')
  await form('하')
  await comeBack(page, sid, 'lost')
  await form('한')
  await expect(input).toHaveValue('가 한')
  expect(await page.evaluate(() => (window as never as { __ends: string[] }).__ends)).toEqual([])
  await cdp.send('Input.insertText', { text: '한' })
  await form('ㄱ')
  await form('글')
  await cdp.send('Input.insertText', { text: '글' })
  await expect(input).toHaveValue('lost\n가 한글')
  expect(await page.evaluate(() => (window as never as { __ends: string[] }).__ends)).toEqual(['한', '글'])
})

test('a syllable left unfinished in one session holds nothing back in the next (#3605)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const next = await newSession(page, 'alpha', 'next task', { tool: 'claude' })
  await newSession(page, 'alpha', 'task', { tool: 'claude' })
  const input = page.getByTestId('prompt-input')
  await input.click()
  await composeStep(page, '가', { start: true })
  await page.evaluate((id) => (window as never as { __store: any }).__store.getState().focusSession(id), next)
  await expect(input).toHaveValue('')
  await input.focus()
  await page.keyboard.type('half')
  await comeBack(page, next, 'lost')
  await expect(input).toHaveValue('lost\nhalf')
})
