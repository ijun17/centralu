import { test, expect, type Page } from '@playwright/test'
import { nextFrames } from './fixtures/control.js'
import { answerTo, bubble, mailLine, party, seed, twoSessions, unfold } from './fixtures/mail-lines.js'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=='

const give = (page: Page, mailId: string, how: 'paste' | 'drop') =>
  page.evaluate(
    ([id, by, b64]) => {
      const dt = new DataTransfer()
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'shot.png', { type: 'image/png' }))
      const at = (testId: string) => document.querySelector(`[data-mail="${id}"] [data-testid="${testId}"]`)!
      if (by === 'paste') at('mail-reply').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
      else for (const type of ['dragenter', 'dragover', 'drop']) at('input-dropzone').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
    },
    [mailId, how, PNG] as const,
  )

const stream = (page: Page) => page.getByTestId('chat-stream')
const fromBottom = (page: Page) => stream(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)

async function inboxWithout(page: Page, mailId: string, lists: ('waiting' | 'feed')[]): Promise<void> {
  await page.evaluate(
    async ([id, names]) => {
      const mail = (window as any).__mock.mail
      const inbox = mail.inbox.bind(mail)
      mail.inbox = async (...q: any[]) => {
        const all = await inbox(...q)
        return { ...all, ...Object.fromEntries(names.map((n) => [n, all[n].filter((m: any) => m.id !== id)])) }
      }
      await (window as any).__store.getState().loadMail()
    },
    [mailId, lists] as const,
  )
}

async function asked(page: Page, spec: Record<string, unknown> = {}): Promise<{ other: string; sid: string; ask: string }> {
  const { other, sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?', ...spec })
  await mailLine(page, sid, [ask], true)
  await expect(bubble(page, ask)).toContainText('Which branch?')
  return { other, sid, ask }
}

test('A mail that waits for the person has its reply box open under it; words sent there close it and show as a bubble (#3013)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  const { sid, ask } = await asked(page)
  const mail = bubble(page, ask)
  const box = mail.getByTestId('mail-reply')
  await expect(box).toBeVisible()
  await expect(box).not.toBeFocused()
  await expect(mail.getByRole('button', { name: 'Reply' })).toHaveCount(0)

  await box.fill('the release branch')
  await box.press('Enter')
  await expect(mail.getByTestId('mail-line-box')).toHaveCount(0)
  await expect(mail.getByRole('button', { name: 'Reply' })).toHaveAttribute('aria-pressed', 'false')
  await expect(mail.getByRole('button', { name: 'Reply' })).toBeFocused()
  const answer = await answerTo(page, ask)
  expect(answer.body).toBe('the release branch')
  await mailLine(page, sid, [answer.id])
  await expect(bubble(page, answer.id).locator('[data-mail-by="person"]')).toContainText('the release branch')
})

test('A choice pressed under the mail answers it and closes the reply box; words are taken instead of a choice (#3013)', async ({ page }) => {
  const { sid, ask } = await asked(page, { choices: ['main', 'release'] })
  const second = await seed(page, { from: party(sid, 'this'), body: 'Which port?', choices: ['80', '90'] })
  await mailLine(page, sid, [second], true)
  await expect(page.getByTestId('mail-line-box')).toHaveCount(2)
  await page.getByTestId(`mail-ask-choices-${ask}-2`).click()
  await expect(bubble(page, ask).getByTestId('mail-line-box')).toHaveCount(0)
  expect(await answerTo(page, ask)).toMatchObject({ body: 'release', choice: { n: 2 } })
  await expect(bubble(page, second).getByTestId('mail-line-box')).toHaveCount(1)
  await bubble(page, second).getByTestId('mail-reply').fill('8080')
  await bubble(page, second).getByTestId('mail-send').click()
  await expect(page.getByTestId('mail-line-box')).toHaveCount(0)
  expect((await answerTo(page, second)).body).toBe('8080')
})

for (const how of ['paste', 'drop'] as const) {
  test(`An image given to the reply box by ${how} goes with the reply, and never into the session's own message too (#3013)`, async ({ page }) => {
    const { sid, ask } = await asked(page)
    await give(page, ask, how)
    await expect(bubble(page, ask).getByTestId('attachment-thumb')).toHaveCount(1)
    await expect(page.getByTestId('attachment-thumb')).toHaveCount(1)
    await bubble(page, ask).getByTestId('mail-reply').fill('This one')
    await bubble(page, ask).getByTestId('mail-send').click()
    await expect(page.getByTestId('attachment-thumb')).toHaveCount(0)
    const answer = await answerTo(page, ask)
    expect(answer.body).toBe(`This one\n\n@/tmp/attachments/${sid}/shot.png`)
    await mailLine(page, sid, [answer.id])
    await expect(bubble(page, answer.id).getByTestId('reply-image').locator('img')).toHaveCount(1)
  })
}

test('A draft started in the Inbox goes on in the panel, and an answer sent from the Inbox closes the box in the panel (#3013)', async ({ page }) => {
  const { ask } = await asked(page)
  const inPanel = bubble(page, ask)
  const inInbox = page.getByTestId('inbox-right')
  await page.getByTestId('counter').click()
  await inInbox.getByTestId('mail-reply').fill('Half a')
  await expect(inPanel.getByTestId('mail-reply')).toHaveValue('Half a')
  await page.getByTestId('inbox-backdrop').click({ position: { x: 5, y: 600 } })
  await expect(page.getByTestId('inbox')).toBeHidden()
  await inPanel.getByTestId('mail-reply').press('End')
  await inPanel.getByTestId('mail-reply').pressSequentially(' reply')
  await page.getByTestId('counter').click()
  await expect(inInbox.getByTestId('mail-reply')).toHaveValue('Half a reply')
  await inInbox.getByTestId('mail-send').click()
  await expect(inPanel.getByTestId('mail-line-box')).toHaveCount(0)
  expect((await answerTo(page, ask)).body).toBe('Half a reply')
})

test('A mail that needs no answer has only a Reply button: it opens the box with the caret in it, folds it again, and a sent reply closes it (#3013)', async ({ page }) => {
  const { ask } = await asked(page, { needsReply: false })
  const mail = bubble(page, ask)
  await expect(mail.getByTestId('mail-reply')).toHaveCount(0)
  const reply = mail.getByRole('button', { name: 'Reply', exact: true })
  await reply.click()
  await expect(mail.getByTestId('mail-reply')).toBeFocused()
  await mail.getByTestId('mail-reply').fill('Thanks, go on')
  await reply.click()
  await expect(mail.getByTestId('mail-reply')).toHaveCount(0)
  await reply.click()
  await expect(mail.getByTestId('mail-reply')).toHaveValue('Thanks, go on')
  await mail.getByTestId('mail-send').click()
  await expect(mail.getByTestId('mail-line-box')).toHaveCount(0)
  expect((await answerTo(page, ask)).body).toBe('Thanks, go on')
})

test('A reply that failed keeps the box and its words (#3013)', async ({ page }) => {
  const { ask } = await asked(page)
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const answer = mail.answer
    mail.answer = async () => ((mail.answer = answer), Promise.reject(new Error('The link dropped')))
  })
  await bubble(page, ask).getByTestId('mail-reply').fill('main')
  await bubble(page, ask).getByTestId('mail-send').click()
  await expect(page.getByText(/The link dropped/)).toBeVisible()
  await expect(bubble(page, ask).getByTestId('mail-reply')).toHaveValue('main')
})

test('A reply that fails after another window answered opens again with its words (#3013)', async ({ page }) => {
  const { ask } = await asked(page)
  await page.evaluate((id) => {
    const mail = (window as any).__mock.mail
    const answer = mail.answer.bind(mail)
    mail.answer = async () => {
      mail.answer = answer
      await answer({ id, text: 'main' })
      await new Promise((later) => ((window as any).__fail = later))
      throw new Error('The link dropped')
    }
  }, ask)
  await bubble(page, ask).getByTestId('mail-reply').fill('release')
  await bubble(page, ask).getByTestId('mail-reply').press('Enter')
  await expect(bubble(page, ask).getByTestId('mail-line-box')).toHaveCount(0)
  await page.evaluate(() => (window as any).__fail())
  await expect(bubble(page, ask).getByTestId('mail-reply')).toHaveValue('release')
})

for (const where of ['in', 'older than'] as const) {
  test(`Words being typed under a mail ${where} the loaded Inbox stay under the caret when another window answers it (#3013)`, async ({ page }) => {
    const { ask } = await asked(page)
    if (where === 'older than') await inboxWithout(page, ask, ['feed'])
    const box = bubble(page, ask).getByTestId('mail-reply')
    await box.pressSequentially('And also')
    await page.evaluate((id) => (window as any).__mock.mail.answer({ id, text: 'main' }), ask)
    await expect(bubble(page, ask).getByRole('button', { name: 'Reply', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.type(' this')
    await expect(box).toHaveValue('And also this')
    await expect(box).toBeFocused()
  })
}

test('A reader a little above the end keeps their place when the agent stops working (#3013)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 })
  const { sid } = await twoSessions(page)
  await page.evaluate(([s, text]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text }), [sid, Array.from({ length: 30 }, (_, i) => `Line ${i} of the answer`).join('\n\n')] as const)
  await expect(page.getByTestId('activity-row')).toBeInViewport()
  await stream(page).hover()
  await page.mouse.wheel(0, -100)
  await expect.poll(() => fromBottom(page)).toBeGreaterThan(99)
  const top = () => page.getByText('Line 25 of the answer', { exact: true }).evaluate((el) => el.getBoundingClientRect().top)
  const at = await top()
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'turn_complete', sessionId: s }), sid)
  await expect(page.getByTestId('activity-row')).toHaveCount(0)
  await nextFrames(page, 5)
  expect(Math.abs((await top()) - at)).toBeLessThanOrEqual(1)
})

test('The conversation follows at the bottom as a reply box opens and closes, and a reader further up keeps their place (#3013)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 })
  const { sid } = await twoSessions(page)
  const words = Array.from({ length: 30 }, (_, i) => `Line ${i} of the answer`).join('\n\n')
  const say = () => page.evaluate(([s, text]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text }), [sid, words] as const)
  await say()
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?' })
  await mailLine(page, sid, [ask], true)
  await expect(bubble(page, ask).getByTestId('mail-line-box')).toHaveAttribute('data-fold', 'open')
  await expect.poll(() => fromBottom(page)).toBeLessThanOrEqual(1)
  await page.evaluate((id) => (window as any).__mock.mail.answer({ id, text: 'main' }), ask)
  await expect(bubble(page, ask).getByTestId('mail-line-box')).toHaveCount(0)
  await expect.poll(() => fromBottom(page)).toBeLessThanOrEqual(1)
  await bubble(page, ask).getByRole('button', { name: 'Reply', exact: true }).evaluate((el: HTMLElement) => el.click())
  await expect(bubble(page, ask).getByTestId('mail-line-box')).toHaveAttribute('data-fold', 'open')
  await expect.poll(() => fromBottom(page)).toBeLessThanOrEqual(1)

  await stream(page).hover()
  await page.mouse.wheel(0, -260)
  await expect.poll(() => fromBottom(page)).toBeGreaterThan(259)
  const top = () => page.getByText('Line 20 of the answer', { exact: true }).evaluate((el) => el.getBoundingClientRect().top)
  await expect(page.getByText('Line 20 of the answer', { exact: true })).toBeInViewport()
  const at = await top()
  await page.evaluate((id) => (document.querySelector(`[data-mail="${id}"] [data-testid="mail-line-reply"]`) as HTMLElement).click(), ask)
  await expect(bubble(page, ask).getByTestId('mail-line-box')).toHaveCount(0)
  expect(Math.abs((await top()) - at)).toBeLessThanOrEqual(1)
})

test('A long mail between agents opened at the bottom keeps its line where it was pressed (#3013)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 })
  const { other, sid } = await twoSessions(page)
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i} of the task`).join('\n\n')
  await page.evaluate(([s, text]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text }), [sid, body] as const)
  const task = await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body })
  await mailLine(page, sid, [task])
  await expect(bubble(page, task).getByTestId('mail-line-summary')).toBeInViewport()
  await expect.poll(() => fromBottom(page)).toBeLessThanOrEqual(1)
  await nextFrames(page, 30)
  const top = () => bubble(page, task).getByTestId('mark-toggle').evaluate((el) => el.getBoundingClientRect().top)
  const at = await top()
  await unfold(bubble(page, task))
  await expect.poll(() => fromBottom(page)).toBeGreaterThan(300)
  expect(Math.abs((await top()) - at)).toBeLessThanOrEqual(1)
})

const pressLine = (page: Page, mailId: string, thenSay?: { sid: string; text: string }) =>
  bubble(page, mailId).getByTestId('mark-toggle').evaluate((el: HTMLElement, say) => {
    for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { bubbles: true }))
    el.click()
    if (say) (window as any).__mock.emit({ type: 'message_delta', sessionId: say.sid, role: 'assistant', text: say.text })
  }, thenSay)

for (const above of [0, 60]) {
  test(`A mail between agents opened ${above} px above the end and folded again gives the place back and leaves the conversation following (#3027)`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 600 })
    const { other, sid } = await twoSessions(page)
    const say = (text: string) => page.evaluate(([s, t]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text: t }), [sid, text] as const)
    await say(Array.from({ length: 30 }, (_, i) => `Line ${i} of the answer`).join('\n\n'))
    const task = await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'Fix the parser.\n\nKeep the old format.' })
    await mailLine(page, sid, [task])
    await expect(bubble(page, task).getByTestId('mail-line-summary')).toBeInViewport()
    await expect.poll(() => fromBottom(page)).toBeLessThanOrEqual(1)
    await stream(page).hover()
    await page.mouse.wheel(0, -above)
    await expect.poll(() => fromBottom(page)).toBeGreaterThanOrEqual(above)
    const before = await fromBottom(page)
    const press = () => pressLine(page, task)
    await press()
    await expect(bubble(page, task).getByTestId('mark-folded')).toHaveAttribute('data-fold', 'open')
    await expect.poll(() => fromBottom(page)).toBeGreaterThan(before + 50)
    await press()
    await expect(bubble(page, task).getByTestId('mark-folded')).toHaveCount(0)
    await expect.poll(async () => Math.abs((await fromBottom(page)) - before)).toBeLessThanOrEqual(1)
    await say(Array.from({ length: 30 }, (_, i) => `Line ${i} of the next answer`).join('\n\n'))
    await expect(page.getByText('Line 29 of the next answer', { exact: true })).toBeInViewport()
  })
}

test('Text that arrives while a mail between agents folds again is followed (#3027)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 })
  const { other, sid } = await twoSessions(page)
  const lines = (of: string) => Array.from({ length: 30 }, (_, i) => `Line ${i} of the ${of}`).join('\n\n')
  await page.evaluate(([s, text]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text }), [sid, lines('answer')] as const)
  const task = await seed(page, { from: party(other, 'Parser'), to: party(sid, 'this'), body: 'Fix the parser.\n\nKeep the old format.' })
  await mailLine(page, sid, [task])
  await expect.poll(() => fromBottom(page)).toBeLessThanOrEqual(1)
  await nextFrames(page, 30)
  await pressLine(page, task)
  await expect.poll(() => fromBottom(page)).toBeGreaterThan(90)
  await pressLine(page, task, { sid, text: lines('next answer') })
  await expect(page.getByText('Line 29 of the next answer', { exact: true })).toBeInViewport()
})

test('An ask to the person that is not in this Inbox shows as not answered, with nothing to press (#3013)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?', choices: ['main', 'release'] })
  await inboxWithout(page, ask, ['waiting', 'feed'])
  await mailLine(page, sid, [ask], true)
  await expect(page.getByTestId(`mail-ask-choices-${ask}`)).toContainText('Not answered')
  await expect(page.getByTestId(`mail-ask-choices-${ask}-1`)).toBeDisabled()
  await expect(bubble(page, ask).getByTestId('mail-line-box')).toHaveCount(0)
  await expect(bubble(page, ask).getByTestId('mail-line-reply')).toHaveCount(0)
})
