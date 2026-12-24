import { test, expect, type Page } from '@playwright/test'
import { nextFrames } from './fixtures/control.js'
import { openGrid } from './fixtures/panel.js'
import { answerTo, bubble, mailLine, party, seed, twoSessions, unfold } from './fixtures/mail-lines.js'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=='

const give = (page: Page, how: 'paste' | 'drop on the box' | 'drop on the conversation') =>
  page.evaluate(
    ([by, b64]) => {
      const dt = new DataTransfer()
      dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'shot.png', { type: 'image/png' }))
      const at = (testId: string) => document.querySelector(`[data-testid="session-view"] [data-testid="${testId}"]`)!
      if (by === 'paste') at('mail-reply').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
      else for (const type of ['dragenter', 'dragover', 'drop']) at(by === 'drop on the box' ? 'input-dropzone' : 'chat-stream').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
    },
    [how, PNG] as const,
  )

const shell = (page: Page) => page.getByTestId('composer-shell')
const replyBox = (page: Page) => shell(page).getByTestId('mail-reply')
const messageBox = (page: Page) => shell(page).getByTestId('prompt-input')
const strip = (page: Page) => shell(page).getByTestId('reply-strip')
const replyTo = (page: Page, mailId: string) => bubble(page, mailId).getByRole('button', { name: 'Reply', exact: true }).click()
const FIRST_WORDS = 'this task'
const turnsSent = (page: Page, sid: string) => page.evaluate((s) => ((window as any).__store.getState().chat[s] ?? []).filter((i: any) => i.kind === 'user').map((i: any) => i.text as string), sid)

const answeredElsewhere = (page: Page, mailId: string) => page.evaluate((id) => (window as any).__mock.mail.answer({ id, text: 'main' }), mailId)

const holdAnswer = (page: Page) =>
  page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const answer = mail.answer
    mail.answer = async (a: unknown) => {
      mail.answer = answer
      const failed = await new Promise((settle) => ((window as any).__settle = settle))
      if (failed) throw new Error('The link dropped')
      return answer.call(mail, a)
    }
  })
const settleAnswer = (page: Page, failed: boolean) => page.evaluate((f) => (window as any).__settle(f), failed)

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

test('The last choice of a mail opens a reply in the person\'s own words in the message box: it sends nothing itself, and the words answer the mail, never the session (#3030)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  const { sid, ask } = await asked(page, { choices: ['main', 'release'] })
  const rows = bubble(page, ask).getByRole('listitem')
  await expect(rows).toHaveText(['1.main', '2.release', '3.Something else'])
  await rows.last().getByRole('button').click()
  await expect(replyBox(page)).toBeFocused()
  await expect(replyBox(page)).toHaveAttribute('placeholder', 'Reply')
  await expect(strip(page)).toContainText('Reply to this')
  await expect(strip(page)).toContainText('Which branch?')
  await expect(messageBox(page)).toHaveCount(0)
  expect(await answerTo(page, ask)).toBeUndefined()

  await page.keyboard.type('a new one')
  await page.keyboard.press('Enter')
  await expect(messageBox(page)).toBeFocused()
  await expect(strip(page)).toHaveCount(0)
  const answer = await answerTo(page, ask)
  expect(answer).toMatchObject({ body: 'a new one', choice: null })
  expect(await turnsSent(page, sid)).toEqual([FIRST_WORDS])
  await expect(rows).toHaveCount(2)
  await expect(bubble(page, ask).getByRole('button', { name: 'Reply', exact: true })).toBeVisible()
})

for (const needsReply of [true, false]) {
  test(`A mail without choices that ${needsReply ? 'waits' : 'needs no answer'} is answered from the message box by its Reply button (#3030)`, async ({ page }) => {
    const { sid, ask } = await asked(page, { needsReply })
    await replyTo(page, ask)
    await expect(replyBox(page)).toBeFocused()
    await page.keyboard.type('Thanks, go on')
    await shell(page).getByTestId('mail-send').press('Enter')
    await expect(messageBox(page)).toBeFocused()
    expect((await answerTo(page, ask)).body).toBe('Thanks, go on')
    expect(await turnsSent(page, sid)).toEqual([FIRST_WORDS])
  })
}

for (const how of ['paste', 'drop on the box', 'drop on the conversation'] as const) {
  test(`An image given by ${how} in a reply goes with the reply, and never into the session's own message (#3030)`, async ({ page }) => {
    const { sid, ask } = await asked(page)
    await replyTo(page, ask)
    await give(page, how)
    await expect(shell(page).getByTestId('attachment-thumb')).toHaveCount(1)
    await replyBox(page).fill('This one')
    await shell(page).getByTestId('mail-send').press('Enter')
    await expect(messageBox(page)).toBeVisible()
    await expect(shell(page).getByTestId('attachment-thumb')).toHaveCount(0)
    const answer = await answerTo(page, ask)
    expect(answer.body).toBe(`This one\n\n@/tmp/attachments/${sid}/shot.png`)
    await mailLine(page, sid, [answer.id])
    await expect(bubble(page, answer.id).getByTestId('reply-image').locator('img')).toHaveCount(1)
  })
}

test('A path from the file panel and a link from a mini app dropped on the conversation go to the reply on screen (#3030)', async ({ page }) => {
  const { sid, ask } = await asked(page)
  await replyTo(page, ask)
  await page.getByTestId('chat-stream').evaluate((el) => {
    const dt = new DataTransfer()
    dt.setData('application/x-cc-path', 'src/a.ts')
    for (const type of ['dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
  })
  await expect(replyBox(page)).toHaveValue('@src/a.ts ')
  await page.getByTestId('chat-stream').evaluate((el) =>
    el.dispatchEvent(new CustomEvent('cc-app-link-drop', { bubbles: true, detail: { uri: 'https://example.com/1', text: 'Card one', from: { appId: 'board', projectId: null } } })),
  )
  await expect(replyBox(page)).toHaveValue('@src/a.ts [Card one](https://example.com/1) ')
  expect(await page.evaluate((s) => (window as any).__store.getState().drafts[s], sid)).toBeUndefined()
})

test('A reply and the session\'s own message keep their words apart, and closing the reply loses neither (#3030)', async ({ page }) => {
  const { ask } = await asked(page)
  const second = await seed(page, { from: party('s9', 'Parser'), body: 'Which port?' })
  await mailLine(page, (await page.evaluate(() => (window as any).__store.getState().focusedSessionId)) as string, [second], true)
  await messageBox(page).fill('a turn')
  await replyTo(page, ask)
  await expect(replyBox(page)).toHaveValue('')
  await replyBox(page).fill('Half a')
  await replyBox(page).press('Escape')
  await expect(messageBox(page)).toHaveValue('a turn')
  await expect(messageBox(page)).toBeFocused()
  await expect(strip(page)).toHaveCount(0)

  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${ask}`).click()
  await expect(page.getByTestId('inbox-right').getByTestId('mail-reply')).toHaveValue('Half a')
  await page.getByTestId('inbox-backdrop').click({ position: { x: 5, y: 600 } })
  await expect(page.getByTestId('inbox')).toBeHidden()

  await replyTo(page, ask)
  await expect(replyBox(page)).toHaveValue('Half a')
  await replyTo(page, second)
  await expect(replyBox(page)).toHaveValue('')
  await expect(replyBox(page)).toBeFocused()
  await expect(strip(page)).toContainText('Which port?')
  await strip(page).getByRole('button', { name: 'Close reply' }).click()
  await expect(messageBox(page)).toHaveValue('a turn')
})

for (const failed of [false, true]) {
  test(`Words typed while a reply is sent are kept when it ${failed ? 'fails, after the words that did not go' : 'arrives'} (#3021)`, async ({ page }) => {
    const { sid, ask } = await asked(page)
    await replyTo(page, ask)
    await holdAnswer(page)
    await page.keyboard.type('main')
    await page.keyboard.press('Enter')
    await expect(replyBox(page)).toHaveValue('')
    await page.keyboard.type('and one more thing')
    await settleAnswer(page, failed)
    if (failed) await expect(page.getByText(/The link dropped/)).toBeVisible()
    else await expect(strip(page)).toContainText('Already answered')
    await expect(replyBox(page)).toHaveValue(failed ? 'main\nand one more thing' : 'and one more thing')
    await expect(replyBox(page)).toBeFocused()
    expect(await turnsSent(page, sid)).toEqual([FIRST_WORDS])
  })
}

for (const where of ['in', 'older than'] as const) {
  test(`Words written to a mail ${where} the loaded Inbox stay a reply when another window answers it, and say so (#3030)`, async ({ page }) => {
    const { sid, ask } = await asked(page)
    if (where === 'older than') await inboxWithout(page, ask, ['feed'])
    await replyTo(page, ask)
    await page.keyboard.type('And also')
    await answeredElsewhere(page, ask)
    await expect(strip(page)).toContainText('Already answered')
    await page.keyboard.type(' this')
    await expect(replyBox(page)).toHaveValue('And also this')
    await page.keyboard.press('Enter')
    await expect(messageBox(page)).toBeFocused()
    expect(await page.evaluate((id) => (window as any).__mock.mail.read({ id }).then((r: any) => r.replies.map((x: any) => x.body).sort()), ask)).toEqual(['And also this', 'main'])
    expect(await turnsSent(page, sid)).toEqual([FIRST_WORDS])
  })
}

test('A reply without words closes when the mail is answered elsewhere, unless the caret is in it (#3030)', async ({ page }) => {
  const { sid, ask } = await asked(page, { choices: ['main', 'release'] })
  const second = await seed(page, { from: party(sid, 'this'), body: 'Which port?' })
  await mailLine(page, sid, [second], true)
  await replyTo(page, second)
  await expect(replyBox(page)).toBeFocused()
  await answeredElsewhere(page, second)
  await expect(strip(page)).toContainText('Already answered')
  await page.getByTestId(`mail-ask-choices-${ask}-other`).click()
  await expect(strip(page)).toContainText('Which branch?')
  await page.getByTestId(`mail-ask-choices-${ask}-2`).focus()
  await page.keyboard.press('Enter')
  await expect(messageBox(page)).toBeVisible()
  expect(await answerTo(page, ask)).toMatchObject({ body: 'release', choice: { n: 2 } })
})

test('A reply that closes by itself does not take the caret (#3030)', async ({ page }) => {
  const { ask } = await asked(page)
  await replyTo(page, ask)
  await expect(replyBox(page)).toBeFocused()
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await answeredElsewhere(page, ask)
  await expect(messageBox(page)).toBeVisible()
  await nextFrames(page, 5)
  await expect(messageBox(page)).not.toBeFocused()
})

test('Closing a reply leaves the caret in the message box while an approval waits, so the next letters are not an answer to it (#3030)', async ({ page }) => {
  const { sid, ask } = await asked(page)
  await page.evaluate((s) => void (window as any).__mock.requestApproval(s, { kind: 'command', command: 'ls', cwd: '/tmp/alpha' }), sid)
  await expect(page.getByTestId('approval-card')).toBeVisible()
  await replyTo(page, ask)
  await expect(replyBox(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.type('yes')
  await expect(messageBox(page)).toHaveValue('yes')
  await expect(page.getByTestId('approval-card')).toBeVisible()
})

test('In a grid panel too short for its message box the last choice raises the box with the caret, and it goes down after the reply (#3030)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  const { other, sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?', choices: ['main', 'release'] })
  await mailLine(page, sid, [ask], true)
  await openGrid(page, [other, sid])
  const panel = page.getByTestId(`grid-panel-${sid}`)
  const box = panel.getByTestId('composer-shell')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(box).not.toHaveAttribute('data-up', 'true')
  await panel.getByTestId(`mail-ask-choices-${ask}-other`).click()
  await expect(box.getByTestId('mail-reply')).toBeFocused()
  await expect(box).toHaveAttribute('data-up', 'true')
  await page.keyboard.type('a new one')
  await page.keyboard.press('Enter')
  await expect(box.getByTestId('prompt-input')).toBeFocused()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(box).not.toHaveAttribute('data-up', 'true')
  expect((await answerTo(page, ask)).body).toBe('a new one')
})

for (const where of ['a grid panel that is not the current session', 'the project screen'] as const) {
  test(`On ${where} the last choice brings the box up with the caret in it (#3030)`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 })
    const { other, sid } = await twoSessions(page)
    const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?', choices: ['main', 'release'] })
    await mailLine(page, sid, [ask], true)
    if (where === 'the project screen') await page.evaluate((s) => {
      const { sessions, arrangeProject, focusProject } = (window as any).__store.getState()
      const { projectId } = sessions[s]
      arrangeProject(projectId, { panels: [`session:${s}`], order: [], hidden: [] })
      focusProject(projectId)
    }, sid)
    else {
      await openGrid(page, [sid, other])
      await page.evaluate((s) => (window as any).__store.getState().focusSession(s, { preferGrid: true }), other)
    }
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.getByTestId(`mail-ask-choices-${ask}-other`).evaluate((el: HTMLElement) => el.click())
    await expect(page.getByTestId('mail-reply')).toBeFocused()
  })
}

test('A choice pressed with the keyboard keeps the focus (#3021)', async ({ page }) => {
  const { ask } = await asked(page, { choices: ['main', 'release'] })
  const choice = page.getByTestId(`mail-ask-choices-${ask}-2`)
  await choice.focus()
  await page.keyboard.press('Enter')
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  await expect(choice).toBeDisabled()
  await expect(choice).toBeFocused()
  await page.keyboard.press('Enter')
  expect(await page.evaluate((id) => (window as any).__mock.mail.read({ id }).then((r: any) => r.replies.length), ask)).toBe(1)
})

test('A reader a little above the end keeps their place when the agent stops working (#3013)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 })
  const { sid } = await twoSessions(page)
  await page.evaluate(([s, text]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text }), [sid, Array.from({ length: 30 }, (_, i) => `Line ${i} of the answer`).join('\n\n')] as const)
  await expect(page.getByTestId('turn-state')).toBeInViewport()
  await stream(page).hover()
  await page.mouse.wheel(0, -100)
  await expect.poll(() => fromBottom(page)).toBeGreaterThan(99)
  const top = () => page.getByText('Line 25 of the answer', { exact: true }).evaluate((el) => el.getBoundingClientRect().top)
  const at = await top()
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'turn_complete', sessionId: s }), sid)
  await expect(page.getByTestId('turn-state')).toHaveCount(0)
  await nextFrames(page, 5)
  expect(Math.abs((await top()) - at)).toBeLessThanOrEqual(1)
})

test('The conversation follows at the bottom as a reply begins and ends, and a reader further up keeps their place (#3030)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 })
  const { sid } = await twoSessions(page)
  const words = Array.from({ length: 30 }, (_, i) => `Line ${i} of the answer`).join('\n\n')
  await page.evaluate(([s, text]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text }), [sid, words] as const)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?', choices: ['main', 'release'] })
  await mailLine(page, sid, [ask], true)
  const other = page.getByTestId(`mail-ask-choices-${ask}-other`)
  await expect(other).toBeInViewport()
  const settled = async () => {
    await nextFrames(page, 30)
    return fromBottom(page)
  }
  expect(await settled()).toBeLessThanOrEqual(1)
  await other.click()
  await expect(strip(page)).toBeVisible()
  expect(await settled()).toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')
  await expect(strip(page)).toHaveCount(0)
  expect(await settled()).toBeLessThanOrEqual(1)
  await other.click()
  await answeredElsewhere(page, ask)
  await expect(other).toHaveCount(0)
  expect(await settled()).toBeLessThanOrEqual(1)

  await stream(page).hover()
  await page.mouse.wheel(0, -260)
  await expect.poll(() => fromBottom(page)).toBeGreaterThan(259)
  const line = page.getByText('Line 20 of the answer', { exact: true })
  await expect(line).toBeInViewport()
  const top = () => line.evaluate((el) => el.getBoundingClientRect().top)
  const at = await top()
  await strip(page).getByRole('button', { name: 'Close reply' }).click()
  await expect(strip(page)).toHaveCount(0)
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
  await expect(page.getByTestId(`mail-ask-choices-${ask}-other`)).toHaveCount(0)
  await expect(bubble(page, ask).getByTestId('mail-line-reply')).toHaveCount(0)
})
