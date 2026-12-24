import { expect, test, type Page } from '@playwright/test'
import { grantClipboard } from './fixtures/clipboard.js'
import { answerTo, bubble, mailLine, party, seed, twoSessions } from './fixtures/mail-lines.js'
import { openRow, pasteAs, value } from './fixtures/secret-row.js'

const MARKER = 'marker-value-3014'
const KEY = `-----BEGIN KEY-----\r\n  ${MARKER}\r\n-----END KEY-----\r\n`

const shell = (page: Page) => page.getByTestId('composer-shell')
const replyBox = (page: Page) => shell(page).getByTestId('mail-reply')
const mark = (page: Page) => page.getByTestId('attachment-list').getByTestId('secret-mark')
const saved = (page: Page) => page.evaluate(() => (window as any).__mock.mockSecrets.savedSecrets as { sessionId: string; file: string; value: string }[])
const refuseSecrets = (page: Page, why: string | null) => page.evaluate((w) => void ((window as any).__mock.mockSecrets.secretRefusal = w), why)

async function replying(page: Page): Promise<{ sid: string; ask: string }> {
  const { sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'May I publish?' })
  await mailLine(page, sid, [ask], true)
  await bubble(page, ask).getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(replyBox(page)).toBeFocused()
  return { sid, ask }
}

const typed = (page: Page) => page.evaluate(() => [...document.querySelectorAll('input, textarea')].map((e) => (e as HTMLInputElement).value).join('\n') + document.documentElement.outerHTML + JSON.stringify({ ...localStorage, ...sessionStorage }))

test('A secret is entered from the reply box’s +, masked, goes to a file, and the mail holds its name and place alone (#3014)', async ({ page }) => {
  const { sid, ask } = await replying(page)
  await page.getByTestId('attach-open').click()
  await expect(page.getByTestId('attach-menu').getByRole('menuitem')).toHaveText(['Attach file', 'Secret'])
  await page.keyboard.press('Escape')
  await openRow(page)
  await page.keyboard.type('NPM_TOKEN')
  await expect(page.getByTestId('secret-add')).toBeDisabled()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('secret-row')).toBeVisible()
  await expect(value(page)).toHaveAttribute('type', 'password')
  await value(page).fill(` ${MARKER} `)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('secret-row')).toBeHidden()
  await expect(mark(page)).toContainText('NPM_TOKEN')
  expect(await typed(page)).not.toContain(MARKER)
  expect(await saved(page)).toEqual([])

  await replyBox(page).fill('Yes, with this')
  await shell(page).getByTestId('mail-send').press('Enter')
  await expect(shell(page).getByTestId('prompt-input')).toBeVisible()
  expect(await saved(page)).toEqual([{ sessionId: sid, file: expect.stringMatching(/^[0-9a-f]{32}$/), value: ` ${MARKER} ` }])
  const answer = await answerTo(page, ask)
  expect(answer.body).toMatch(/^Yes, with this\n\nSecret "NPM_TOKEN": \/tmp\/secrets\/[0-9a-f]{32}$/)
  await mailLine(page, sid, [answer.id])
  await expect(bubble(page, answer.id).getByTestId('secret-mark')).toContainText('NPM_TOKEN')
  await expect(bubble(page, answer.id).getByTestId('secret-deleted-after')).toHaveText('Deleted after 24 hours')
  await expect(bubble(page, answer.id)).not.toContainText('/tmp/secrets')
  expect(await typed(page)).not.toContain(MARKER)
})

test('A value of several lines is held exactly as pasted, and the row says how many lines, on one line (#3014)', async ({ page }) => {
  await replying(page)
  await openRow(page)
  await page.keyboard.type('DEPLOY_KEY')
  const height = await value(page).evaluate((el) => el.getBoundingClientRect().height)
  for (const [text, says] of [['  a\nb', '2 lines'], [KEY, '3 lines']] as const) {
    await pasteAs(page, text)
    await expect(value(page)).toHaveValue(says)
  }
  expect(await value(page).evaluate((el) => el.getBoundingClientRect().height)).toBe(height)
  expect(await typed(page)).not.toContain(MARKER)
  await value(page).press('x')
  await expect(value(page)).toHaveValue('3 lines')
  await value(page).press('Backspace')
  await expect(value(page)).toHaveValue('')
  await expect(value(page)).toHaveAttribute('type', 'password')
  await pasteAs(page, KEY)
  await page.getByTestId('secret-add').click()
  await shell(page).getByTestId('mail-send').press('Enter')
  await expect.poll(async () => (await saved(page)).map((s) => s.value)).toEqual([KEY])
})

test('CRLF comes through the browser’s own clipboard unchanged (#3014)', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'the headless WebKit has no clipboard a page can put CRLF on; pasted above by an event')
  await replying(page)
  await grantClipboard(page)
  await openRow(page)
  await page.keyboard.type('DEPLOY_KEY')
  await page.evaluate((t) => navigator.clipboard.writeText(t), KEY)
  await value(page).focus()
  await page.keyboard.press('ControlOrMeta+v')
  await expect(value(page)).toHaveValue('3 lines')
  await page.keyboard.press('Enter')
  await shell(page).getByTestId('mail-send').press('Enter')
  await expect.poll(async () => (await saved(page)).map((s) => s.value)).toEqual([KEY])
})

test('A secret is taken off before sending, and one still in its row stops Send and says why; the message box has no menu at its + (#3014)', async ({ page }) => {
  const { ask } = await replying(page)
  await openRow(page)
  await page.keyboard.type('A')
  await value(page).fill(MARKER)
  await replyBox(page).fill('Go on')
  await shell(page).getByTestId('mail-send').press('Enter')
  await expect(page.getByTestId('toast')).toContainText('Press Add for the secret or close its row, then send')
  expect(await answerTo(page, ask)).toBeUndefined()
  await value(page).press('Enter')
  await page.getByRole('button', { name: 'Remove secret A' }).click()
  await expect(mark(page)).toHaveCount(0)

  await openRow(page)
  await value(page).fill(MARKER)
  await value(page).press('Escape')
  await expect(page.getByTestId('secret-row')).toBeHidden()
  await expect(replyBox(page)).toHaveValue('Go on')
  await openRow(page)
  await expect(value(page)).toHaveValue('')
  await page.getByTestId('secret-close').click()
  await shell(page).getByTestId('mail-send').press('Enter')
  await expect(shell(page).getByTestId('prompt-input')).toBeVisible()
  expect((await answerTo(page, ask)).body).toBe('Go on')
  expect(await saved(page)).toEqual([])
  await expect(page.getByTestId('attach-open')).toHaveAccessibleName('Attach file')
  await expect(page.getByTestId('attach-open')).not.toHaveAttribute('aria-haspopup', 'menu')
})

test('A refused file sends no mail, a refused mail writes it again at the next try: words and mark stay each time (#3014)', async ({ page }) => {
  const { ask } = await replying(page)
  await openRow(page)
  await page.keyboard.type('NPM_TOKEN')
  await value(page).fill(MARKER)
  await value(page).press('Enter')
  await replyBox(page).fill('Use it')
  const send = () => shell(page).getByTestId('mail-send').press('Enter')

  await refuseSecrets(page, 'Box runs an older Centralu that cannot take a secret. Update it, then send again. Nothing was sent.')
  await send()
  await expect(page.getByTestId('toast')).toContainText('Box runs an older Centralu')
  await expect(replyBox(page)).toHaveValue('Use it')
  await expect(mark(page)).toHaveCount(1)
  expect(await answerTo(page, ask)).toBeUndefined()

  await refuseSecrets(page, null)
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const answer = mail.answer
    mail.answer = async () => {
      mail.answer = answer
      throw new Error('The link dropped')
    }
  })
  await send()
  await expect(page.getByTestId('toast')).toContainText('The link dropped')
  await expect(replyBox(page)).toHaveValue('Use it')
  await expect(mark(page)).toHaveCount(1)
  expect(await saved(page)).toHaveLength(1)

  await refuseSecrets(page, 'This Centralu host is older than the window and cannot take a secret.')
  await send()
  await expect(page.getByTestId('toast')).toContainText('older than the window')
  await expect(mark(page)).toHaveCount(1)
  expect(await answerTo(page, ask)).toBeUndefined()

  await refuseSecrets(page, null)
  await send()
  await expect(shell(page).getByTestId('prompt-input')).toBeVisible()
  const [first, second] = await saved(page)
  expect(first?.value).toBe(MARKER)
  expect(second).toEqual(first)
  expect((await answerTo(page, ask)).body).toContain(`Secret "NPM_TOKEN": /tmp/secrets/${first?.file}`)
  expect(JSON.stringify(await page.evaluate(() => (window as any).__store.getState().replyDrafts))).not.toContain(MARKER)
})

test('What stands in the open row waits while another mail is read, as the words do (#3014)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const [one, two] = [await seed(page, { from: party(sid, 'this'), body: 'May I publish?' }), await seed(page, { from: party(sid, 'this'), body: 'And the docs?' })]
  await page.getByTestId('counter').click()
  const pane = page.getByTestId('inbox-right')
  await page.getByTestId(`mail-waiting-${one}`).click()
  await expect(pane).toContainText('May I publish?')
  await openRow(page, pane)
  await page.keyboard.type('DEPLOY_KEY')
  await pasteAs(page, KEY)
  await page.getByTestId(`mail-waiting-${two}`).click()
  await expect(pane).toContainText('And the docs?')
  await expect(value(page)).toBeHidden()
  await page.getByTestId(`mail-waiting-${one}`).click()
  await expect(value(page)).toHaveValue('3 lines')
  await page.getByTestId('secret-add').click()
  await expect(mark(page)).toContainText('DEPLOY_KEY')
})

test('A mail that joins the chain leaves the caret where the person types, in the value and in the words (#3014)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'May I publish?' })
  await page.getByTestId('counter').click()
  const pane = page.getByTestId('inbox-right')
  await page.getByTestId(`mail-waiting-${ask}`).click()
  await expect(pane).toContainText('May I publish?')
  await openRow(page, pane)
  await page.keyboard.type('KEY')
  await page.keyboard.press('Tab')
  await page.keyboard.type(MARKER.slice(0, 6))
  await seed(page, { from: party(sid, 'this'), body: 'It is version 2.', needsReply: false, replyTo: ask })
  await expect(pane).toContainText('It is version 2.')
  await page.keyboard.type(MARKER.slice(6))
  await expect(value(page)).toHaveValue(MARKER)
  await expect(page.getByTestId('secret-name')).toHaveValue('KEY')

  await pane.getByTestId('mail-reply').click()
  await page.keyboard.type('Use ')
  await seed(page, { from: party(sid, 'this'), body: 'And it is signed.', needsReply: false, replyTo: ask })
  await expect(pane).toContainText('And it is signed.')
  await page.keyboard.type('this')
  await expect(pane.getByTestId('mail-reply')).toHaveValue('Use this')
  await expect(page.getByTestId('secret-name')).toHaveValue('KEY')
})

test('A row still open when its mail is opened again takes no caret: only choosing Secret does (#3014)', async ({ page }) => {
  const { ask } = await replying(page)
  await openRow(page)
  await page.keyboard.type('KEY')
  await replyBox(page).press('Escape')
  await expect(page.getByTestId('secret-row')).toBeHidden()
  await bubble(page, ask).getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(page.getByTestId('secret-name')).toHaveValue('KEY')
  await expect(replyBox(page)).toBeFocused()
  await openRow(page)
})

test('Whatever closes the row or takes a mark away puts the caret in the reply, so its words pick no choice (#3014)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'What about the old notes?', choices: ['keep', 'delete'] })
  await page.getByTestId('counter').click()
  const pane = page.getByTestId('inbox-right')
  await page.getByTestId(`mail-waiting-${ask}`).click()
  await expect(pane).toContainText('What about the old notes?')
  await page.getByTestId(`mail-ask-choices-${ask}-own`).click()
  const reply = pane.getByTestId('mail-reply')
  const closings = {
    Escape: () => page.keyboard.press('Escape'),
    Close: () => page.getByTestId('secret-close').click(),
    Add: async () => {
      await page.keyboard.type('KEY')
      await value(page).fill(MARKER)
      await page.keyboard.press('Enter')
    },
  }
  for (const [how, close] of Object.entries(closings)) {
    await openRow(page, pane)
    await close()
    await expect(reply, how).toBeFocused()
    await page.keyboard.type('2 ')
  }
  await mark(page).getByRole('button').click()
  await expect(reply).toBeFocused()
  await page.keyboard.type('notes')
  await expect(reply).toHaveValue('2 2 2 notes')
  expect(await answerTo(page, ask)).toBeUndefined()
})

test('A key held down in the row adds the secret or closes the row, and does no more in the reply; Tab goes on (#3014)', async ({ page }) => {
  const { ask } = await replying(page)
  await page.keyboard.type('Use ')
  const held = async (key: string) => {
    for (let i = 0; i < 4; i++) await page.keyboard.down(key)
    await page.keyboard.up(key)
  }
  await openRow(page)
  for (let i = 0; i < 2; i++) await page.keyboard.down('Tab')
  await page.keyboard.up('Tab')
  await expect(value(page)).not.toBeFocused()
  await page.getByTestId('secret-name').focus()
  await held('Escape')
  await expect(replyBox(page)).toBeFocused()
  await openRow(page)
  await page.keyboard.type('KEY')
  await value(page).fill(MARKER)
  await held('Enter')
  await expect(mark(page)).toContainText('KEY')
  await page.keyboard.type('this')
  await expect(replyBox(page)).toHaveValue('Use this')
  expect(await answerTo(page, ask)).toBeUndefined()
})

test('A value let go beside its field stays out of the reply’s words (#3086)', async ({ page }) => {
  await replying(page)
  await openRow(page)
  await page.keyboard.type('FIRST')
  await value(page).fill('one')
  await value(page).press('Enter')
  await openRow(page)
  for (const spot of ['secret-name', 'secret-add', 'secret-row', 'secret-mark', 'attach-open']) {
    await page.getByTestId(spot).evaluate((el, text) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.setData('text/plain', text)
      for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
    }, MARKER)
  }
  await expect(replyBox(page)).toHaveValue('')
})

const addSecret = async (page: Page, name: string) => {
  await openRow(page)
  await page.keyboard.type(name)
  await value(page).fill(MARKER)
  await value(page).press('Enter')
  await expect(mark(page)).toContainText(name)
}

test('A secret put in for a mail stays with that mail: an ordinary message after the reply is closed carries neither its value nor its name (#3084)', async ({ page }) => {
  const { sid, ask } = await replying(page)
  await addSecret(page, 'NPM_TOKEN')
  await replyBox(page).fill('Use it')
  await replyBox(page).press('Escape')
  await expect(shell(page).getByTestId('prompt-input')).toHaveValue('Use it')
  await expect(mark(page)).toHaveCount(0)
  expect(await typed(page)).not.toContain('NPM_TOKEN')
  expect(await typed(page)).not.toContain(MARKER)
  await shell(page).getByTestId('send').press('Enter')
  await expect(shell(page).getByTestId('prompt-input')).toHaveValue('')
  const turns = await page.evaluate((s) => JSON.stringify((window as any).__store.getState().chat[s]) + JSON.stringify((window as any).__mock.heldMessages.get(s)), sid)
  expect(turns).toContain('Use it')
  expect(turns).not.toContain('NPM_TOKEN')
  expect(turns).not.toContain(MARKER)
  expect(await saved(page)).toEqual([])
  await bubble(page, ask).getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(mark(page)).toContainText('NPM_TOKEN')
})

test('A secret put in for one mail never goes out with the answer to another (#3084)', async ({ page }) => {
  const { sid, ask } = await replying(page)
  const other = await seed(page, { from: party(sid, 'this'), body: 'And the docs?' })
  await mailLine(page, sid, [other], true)
  await addSecret(page, 'NPM_TOKEN')
  await replyBox(page).fill('Yes')
  await bubble(page, other).getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(shell(page).getByTestId('reply-strip')).toContainText('And the docs?')
  await expect(mark(page)).toHaveCount(0)
  await shell(page).getByTestId('mail-send').press('Enter')
  await expect.poll(async () => (await answerTo(page, other))?.body).toBe('Yes')
  expect(await saved(page)).toEqual([])
  await bubble(page, ask).getByRole('button', { name: 'Reply', exact: true }).click()
  await expect(mark(page)).toContainText('NPM_TOKEN')
  await shell(page).getByTestId('mail-send').press('Enter')
  await expect.poll(async () => (await answerTo(page, ask))?.body).toContain('Secret "NPM_TOKEN"')
  expect(await saved(page)).toHaveLength(1)
})
