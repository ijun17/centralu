import { test, expect, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/control.js'

const QUESTION = 'Delete the trashed session "Fix the parser" on the linked machine "Laptop" for good? Its 4 messages (2.0 KB) leave this computer. This cannot be undone.'

async function raise(page: Page, question: string, client: string | null = null, session: string | null = null): Promise<string> {
  return page.evaluate(({ q, c, s }) => (window as any).__mock.raiseHostRequest(q, { client: c, session: s }), { q: question, c: client, s: session })
}

const answers = (page: Page) => page.evaluate(() => (window as any).__mock.hostRequestAnswers as { requestId: string; decision: string }[])

test('a host request names what goes and who asked, and Allow answers it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await raise(page, QUESTION, '"host-rpc"')
  const card = page.getByTestId('host-request-card')
  await expect(card).toBeVisible()
  await expect(page.getByTestId('host-request-detail')).toHaveText(QUESTION)
  await expect(page.getByTestId('host-request-from')).toContainText('"host-rpc"')
  await page.getByTestId('host-request-allow').click()
  await expect(card).toBeHidden()
  expect(await answers(page)).toEqual([{ requestId: id, decision: 'allow' }])
})

test('a host request is in the number of the icon and not in the Inbox’s, which has no row for it (#3650)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sessionId = await newSession(page, 'alpha', 'one')
  const badge = () => page.evaluate(() => (window as any).__mock.badge as number)
  await page.evaluate((id) => (window as any).__mock.requestApproval(id, { kind: 'command', command: 'make', cwd: '/tmp/alpha' }, 'r1'), sessionId)
  await expect.poll(badge).toBe(1)
  await raise(page, QUESTION)
  await raise(page, 'Delete another?')
  await expect.poll(badge).toBe(3)
  await expect(page.getByTestId('count-waiting')).toHaveText('1')
  await page.getByTestId('host-request-deny').click()
  await expect.poll(badge).toBe(2)
})

test('a host request stands in front of the Inbox and the settings, and Allow closes neither (#3650)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sessionId = await newSession(page, 'alpha', 'one')
  await page.evaluate((id) => (window as any).__mock.requestApproval(id, { kind: 'command', command: 'make', cwd: '/tmp/alpha' }, 'r1'), sessionId)
  const card = page.getByTestId('host-request-card')
  const allow = async () => {
    const id = await raise(page, QUESTION)
    await page.getByTestId('host-request-allow').click()
    await expect(card).toBeHidden()
    expect((await answers(page)).at(-1)).toEqual({ requestId: id, decision: 'allow' })
  }
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox').getByTestId('approve-allow')).toBeEnabled()
  await raise(page, QUESTION)
  await expect(card).toBeVisible()
  await page.keyboard.press('y')
  await page.keyboard.press('Escape')
  expect(await page.evaluate(() => (window as any).__mock.approvalAnswers)).toEqual([])
  await page.getByTestId('host-request-deny').click()
  await expect(card).toBeHidden()
  await allow()
  await expect(page.getByTestId('inbox')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toBeHidden()

  await page.evaluate(() => (window as any).__store.getState().openSettingsAt('appearance'))
  await expect(page.getByTestId('settings-panel')).toBeVisible()
  await allow()
  await expect(page.getByTestId('settings-panel')).toBeVisible()
})

test('an answer to a host request leaves the keyboard in what opened over the message box after it (#3650)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sessionId = await newSession(page, 'alpha', 'one')
  const box = page.getByTestId('prompt-input')
  await box.click()
  await raise(page, QUESTION)
  await expect(page.getByTestId('host-request-card')).toBeVisible()
  await page.evaluate(() => (window as any).__store.getState().openSettingsAt('appearance'))
  await expect(page.getByTestId('settings-panel')).toBeFocused()
  await page.getByTestId('host-request-allow').click()
  await expect(page.getByTestId('host-request-card')).toBeHidden()
  await expect(page.getByTestId('settings-panel')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(box).toBeFocused()

  await page.evaluate((id) => (window as any).__mock.requestApproval(id, { kind: 'command', command: 'make', cwd: '/tmp/alpha' }, 'r1'), sessionId)
  await raise(page, QUESTION)
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox').getByTestId('approve-allow')).toBeEnabled()
  await page.getByTestId('host-request-deny').click()
  await expect(page.getByTestId('host-request-card')).toBeHidden()
  await expect(box).not.toBeFocused()
  await page.keyboard.press('y')
  await expect.poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers)).toEqual([{ sessionId, requestId: 'r1', decision: 'allow' }])
  await expect(box).toHaveValue('')
})

test('a host request from a session credential names the session it says it runs under', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await raise(page, QUESTION, '"host-rpc"', '"Assistant"')
  await expect(page.getByTestId('host-request-from')).toHaveText(
    'A program on this computer (it calls itself "host-rpc"), which says it runs under the session "Assistant", asks, and waits',
  )
  await page.getByTestId('host-request-deny').click()
  await raise(page, QUESTION)
  await expect(page.getByTestId('host-request-from')).toHaveText('A program on this computer asks, and waits')
})

test('a host request is never answered by a key: y in the window allows nothing', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await raise(page, QUESTION)
  await expect(page.getByTestId('host-request-card')).toBeVisible()
  await page.locator('body').click()
  await page.keyboard.press('y')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('host-request-card')).toBeVisible()
  expect(await answers(page)).toEqual([])
})

test('keys do not pass a host request, and the message box still takes text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sessionId = await newSession(page, 'alpha', 'one')
  const box = page.getByTestId('prompt-input')
  const approvals = () => page.evaluate(() => (window as any).__mock.approvalAnswers as unknown[])
  await page.evaluate((id) => (window as any).__mock.requestApproval(id, { kind: 'command', command: 'make', cwd: '/tmp/alpha' }, 'r1'), sessionId)
  await expect(page.getByTestId('approve-allow')).toBeEnabled()
  await raise(page, QUESTION)
  await expect(page.getByTestId('host-request-card')).toBeVisible()
  await box.click()
  await page.keyboard.type('yes')
  await page.keyboard.press('ControlOrMeta+Shift+Y')
  await page.keyboard.press('ControlOrMeta+Shift+D')
  await expect(box).toHaveValue('yes')
  await box.blur()
  await page.keyboard.press('y')
  await page.keyboard.press('n')
  expect(await approvals()).toEqual([])
  await page.getByTestId('host-request-deny').click()
  await expect(page.getByTestId('host-request-card')).toBeHidden()
  await expect(box).toBeFocused()
  await page.keyboard.press('ControlOrMeta+Shift+Y')
  await expect.poll(approvals).toEqual([{ sessionId, requestId: 'r1', decision: 'allow' }])
})

test('a session opened under a host request takes the keyboard into its message box', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await raise(page, QUESTION)
  await expect(page.getByTestId('host-request-card')).toBeVisible()
  await newSession(page, 'alpha')
  await expect(page.getByTestId('prompt-input')).toBeFocused()
  await expect(page.getByTestId('host-request-card')).toBeVisible()
})

test('an answer that did not arrive can be given again, with the keyboard still on its button', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await raise(page, QUESTION)
  await page.evaluate(() => {
    const { requests } = (window as any).__mock
    const answer = requests.answer
    requests.answer = async () => {
      requests.answer = answer
      throw new Error('The host did not answer')
    }
  })
  const deny = page.getByTestId('host-request-deny')
  await expect(deny).toBeEnabled()
  await deny.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('The host did not answer')).toBeVisible()
  await expect(deny).toBeEnabled()
  await expect(deny).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('host-request-card')).toBeHidden()
  expect(await answers(page)).toEqual([{ requestId: id, decision: 'deny' }])
})

test('host requests stand one at a time, oldest first; Deny moves to the next, and a withdrawn one goes', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const first = await raise(page, 'Delete "one" for good?')
  const second = await raise(page, 'Delete "two" for good?')
  await raise(page, 'Delete "three" for good?')
  await expect(page.getByTestId('host-request-detail')).toHaveText('Delete "one" for good?')
  await expect(page.getByTestId('host-request-more')).toHaveText('2 more wait')
  await page.getByTestId('host-request-deny').click()
  await expect(page.getByTestId('host-request-detail')).toHaveText('Delete "two" for good?')
  await page.evaluate((r) => (window as any).__mock.withdrawHostRequest(r), second)
  await expect(page.getByTestId('host-request-detail')).toHaveText('Delete "three" for good?')
  await expect(page.getByTestId('host-request-more')).toBeHidden()
  expect(await answers(page)).toEqual([{ requestId: first, decision: 'deny' }])
})

test('the next card does not take a click meant for the last: its buttons wait a moment', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const first = await raise(page, 'Delete "one" for good?')
  await raise(page, 'Delete "two" for good?')
  await page.getByTestId('host-request-deny').click()
  await expect(page.getByTestId('host-request-detail')).toHaveText('Delete "two" for good?')
  await expect(page.getByTestId('host-request-allow')).toBeDisabled()
  await page.getByTestId('host-request-allow').click({ force: true })
  expect(await answers(page)).toEqual([{ requestId: first, decision: 'deny' }])
  await expect(page.getByTestId('host-request-allow')).toBeEnabled()
})

test('answered by key, a host request gives the keyboard back to what had it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'one')
  const box = page.getByTestId('prompt-input')
  await box.fill('half a thought')
  await raise(page, QUESTION)
  await expect(page.getByTestId('host-request-deny')).toBeEnabled()
  await expect(box).toBeFocused()
  await page.getByTestId('host-request-deny').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('host-request-card')).toBeHidden()
  await expect(box).toBeFocused()
  await expect(box).toHaveValue('half a thought')
})

test('a long question shows whole: a line of parameters with no spaces wraps instead of running off the card', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const params = `{"projectId":"p1","note":"${'x'.repeat(1500)}","tail":"END"}`
  await raise(page, `Allow projects.delete? A program on this computer called it with ${JSON.stringify(params)}.`)
  const detail = page.getByTestId('host-request-detail')
  await expect(detail).toContainText('END')
  const inside = await detail.evaluate((el) => {
    el.scrollTop = el.scrollHeight
    const node = [...el.childNodes].find((n) => n.textContent?.includes('END'))
    if (!node) return false
    const range = document.createRange()
    const at = node.textContent!.indexOf('END')
    range.setStart(node, at)
    range.setEnd(node, at + 3)
    const word = range.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return word.width > 0 && word.left >= box.left && word.right <= box.right
  })
  expect(inside).toBe(true)
})
