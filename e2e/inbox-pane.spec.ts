import { expect, test, type Page } from '@playwright/test'
import { failTurn, inboxRows, newSession, setup } from './fixtures/control.js'
import { countRenders, rendersSince } from './fixtures/renders.js'
import { screenshots } from './fixtures/screenshots.js'
import { setTextSize } from './fixtures/pages.js'

const YOU = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const party = (sid: string, name: string) => ({ address: `session:mock/${sid}`, kind: 'session', sessionId: sid, name, state: 'idle' })
const seed = (page: Page, spec: Record<string, unknown>) => page.evaluate((s) => (window as any).__mock.seedMail(s) as string, spec)
const right = (page: Page) => page.getByTestId('inbox-right')

async function wide(page: Page, projects: string[] = ['/tmp/alpha']): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 860 })
  await setup(page, { projects })
}

const painted = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

async function noConversation(page: Page): Promise<void> {
  for (const id of ['chat-stream', 'msg-user', 'prompt-input']) await expect(right(page).getByTestId(id)).toHaveCount(0)
}

test('an approval’s row shows its card alone under the session’s header, and Open session goes to the session', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Cleaner')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => (window as any).__mock.requestApproval(s, { kind: 'command', command: 'ls -la', cwd: '/tmp/alpha' }, 'r1'), sid)
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('Cleaner')
  await expect(right(page).getByTestId('approval-card')).toBeVisible()
  await noConversation(page)
  await right(page).getByTestId('pane-open-session').click()
  await expect(page.getByTestId('inbox')).toBeHidden()
  await expect(page.getByTestId('session-name')).toHaveText('Cleaner')
})

test('a question’s row shows its card alone', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Writer')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate(
    (s) =>
      (window as any).__mock.emit({
        type: 'question_request',
        sessionId: s,
        requestId: 'q1',
        questions: [{ question: 'Which line?', header: 'Hero', multiSelect: false, options: [{ label: 'One', description: '' }, { label: 'Two', description: '' }] }],
      }),
    sid,
  )
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('question-card')).toContainText('Which line?')
  await noConversation(page)
})

test('a failed turn’s row shows its line and its last answer only, and one that ended without words says so', async ({ page }) => {
  await wide(page)
  const said = await newSession(page, 'alpha', 'Said')
  const silent = await newSession(page, 'alpha', 'Silent')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate(
    ([a, b]) => {
      const m = (window as any).__mock
      const error = { code: 'internal', message: 'boom', retryable: false }
      m.emit({ type: 'message_delta', sessionId: a, role: 'assistant', text: 'An earlier answer.' })
      m.emit({ type: 'tool_call', sessionId: a, callId: 'c1', summary: { tool: 'Read', title: 'notes.md', paths: [] } })
      m.emit({ type: 'tool_result', sessionId: a, callId: 'c1', ok: true, summary: 'read' })
      m.emit({ type: 'message_delta', sessionId: a, role: 'assistant', text: 'The last answer.' })
      m.emit({ type: 'error', sessionId: a, error })
      m.emit({ type: 'tool_call', sessionId: b, callId: 'c2', summary: { tool: 'Read', title: 'notes.md', paths: [] } })
      m.emit({ type: 'tool_result', sessionId: b, callId: 'c2', ok: true, summary: 'read' })
      m.emit({ type: 'error', sessionId: b, error })
    },
    [said, silent],
  )
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${said}`).click({ position: { x: 40, y: 12 } })
  await expect(right(page).getByTestId('last-answer')).toHaveText(/The last answer\./)
  await expect(page.locator(`[data-testid="inbox-continue-${said}"], [data-testid="pane-continue-${said}"]`)).toHaveCount(0)
  await expect(right(page).getByTestId('last-answer')).not.toContainText('An earlier answer.')
  await expect(right(page).getByTestId(`mail-bubble-${said}`)).toContainText(/ stopped with an error: boom$/)
  await noConversation(page)
  await page.getByTestId(`mail-waiting-${silent}`).click({ position: { x: 40, y: 12 } })
  await expect(right(page).getByTestId('last-answer-none')).toContainText('No answer in words')
})

for (const width of [1400, 700])
  test(`a proposal’s row leads to its whole card, and Open session to the Assistant, in a window ${width} px wide (#3477)`, async ({ page }) => {
    await wide(page)
    await page.setViewportSize({ width, height: 860 })
    const content = Array.from({ length: 40 }, (_, i) => `${i + 1}. Read the notes of the day.`).join('\n')
    await page.evaluate((text) => (window as any).__mock.saveProposal({ skill: { name: 'weekly-report', content: text } }), content)
    await page.getByTestId('counter').click()
    const id = 'proposal:skill:weekly-report'
    await page.getByTestId(`mail-waiting-${id}`).click()
    await expect(right(page).getByTestId(`mail-bubble-${id}`)).toContainText('The assistant wants to save the skill weekly-report')
    const card = right(page).getByTestId('skill-proposal-weekly-report')
    await expect(card.getByTestId('skill-approve-weekly-report')).toBeEnabled()
    expect(await card.locator('pre').evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
    await right(page).getByTestId(`pane-open-${id}`).click()
    await expect(page.getByTestId('inbox')).toBeHidden()
    expect(await page.evaluate(() => (window as any).__store.getState().view)).toBe('assistant')
  })

test('the cursor on a mail reads it and shows its direct replies; moving on shows the next, with its own', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const lexer = party(sid, 'Lexer')
  const older = await seed(page, { from: lexer, body: 'Keep the old flag?' })
  await seed(page, { from: YOU, to: lexer, body: 'Why keep it?', needsReply: false, replyTo: older })
  const newer = await seed(page, { from: lexer, body: 'Merge now?' })
  const r1 = await seed(page, { from: YOU, to: lexer, body: 'Did WebKit pass?', needsReply: false, replyTo: newer })
  const r2 = await seed(page, { from: lexer, body: 'Yes, 212 passed.', needsReply: false, replyTo: newer })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId(`mail-bubble-${r1}`)).toContainText('Did WebKit pass?')
  await expect(right(page).getByTestId(`mail-bubble-${r2}`)).toContainText('Yes, 212 passed.')
  const y = async (id: string) => (await right(page).getByTestId(`mail-bubble-${id}`).boundingBox())!.y
  expect(await y(newer)).toBeLessThan(await y(r1))
  expect(await y(r1)).toBeLessThan(await y(r2))
  await expect.poll(() => page.evaluate((id) => (window as any).__store.getState().mail.feed.find((m: { id: string }) => m.id === id)?.unread, newer)).toBe(false)
  await noConversation(page)
  await page.keyboard.press('j')
  await expect(right(page).getByTestId('mail-message')).toContainText('Keep the old flag?')
  await expect(right(page).getByTestId('mail-message')).toContainText('Why keep it?')
  await expect(right(page).getByTestId('mail-message')).not.toContainText('Merge now?')
})

test('what the pane shows takes a press at once as the cursor moves', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  await seed(page, { from: party(sid, 'Lexer'), body: 'First?' })
  await seed(page, { from: party(sid, 'Lexer'), body: 'Second?' })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Second?')
  await page.keyboard.press('j')
  await expect(right(page).getByTestId('mail-message')).toContainText('First?')
  await right(page).getByTestId('mail-reply').click()
  await expect(right(page).getByTestId('mail-reply')).toBeFocused()
})

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg=='
const give = (page: Page, by: 'paste' | 'drop', file: { name: string; type: string } | string) =>
  page.evaluate(([how, f, b64]) => {
    const dt = new DataTransfer()
    if (typeof f === 'string') dt.setData('text/plain', f)
    else dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }))
    const inPane = (id: string) => document.querySelector(`[data-testid="inbox-right"] [data-testid="${id}"]`)!
    if (how === 'paste') inPane('mail-reply').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
    else for (const type of ['dragenter', 'dragover', 'drop']) inPane('input-dropzone').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
  }, [by, file, PNG] as const)
const image = (name: string) => ({ name, type: 'image/png' })

const sentBody = (page: Page) => page.evaluate(() => (window as any).__store.getState().mail.feed.find((m: { sender: { kind: string } }) => m.sender.kind === 'person')?.body as string | undefined)

test('a reply takes files pasted, dropped and picked, sends the ones left by their paths, and the thread shows them again later (#3006)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const asked = await seed(page, { from: party(sid, 'Lexer'), body: 'Which layout?' })
  await page.getByTestId('counter').click()
  const pane = right(page)
  await give(page, 'drop', 'see the picture')
  await expect(pane.getByTestId('mail-reply')).toHaveValue(/^see the picture\s*$/)
  await give(page, 'paste', image('pasted.png'))
  await expect(pane.getByTestId('attachment-thumb')).toHaveCount(1)
  await give(page, 'drop', image('dropped.png'))
  await expect(pane.getByTestId('attachment-thumb')).toHaveCount(2)
  await pane.getByTestId('attach-input').setInputFiles({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('x') })
  await expect(pane.getByTestId('attachment-item')).toHaveCount(3)
  await pane.getByRole('button', { name: 'Remove attachment dropped.png' }).click()
  await expect(pane.getByTestId('attachment-item')).toHaveCount(2)
  await pane.getByTestId('mail-send').click()
  const dir = `/tmp/attachments/${sid}`
  await expect.poll(() => sentBody(page)).toBe(`see the picture\n\n@${dir}/pasted.png\n@${dir}/notes.pdf`)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toBeHidden()
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${asked}`).click()
  const thread = pane.getByTestId('mail-message')
  const shown = thread.getByTestId('reply-image').locator('img')
  await expect(shown).toHaveCount(1)
  await expect.poll(() => shown.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(2)
  await expect(thread.getByTestId('msg-user-attachment')).toHaveText(/notes\.pdf/)
  await expect(pane.getByTestId('attachment-item')).toHaveCount(0)
})

test('an image goes without words, and a reply that failed keeps its files (#3006)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  await seed(page, { from: party(sid, 'Lexer'), body: 'Which layout?' })
  await page.getByTestId('counter').click()
  const pane = right(page)
  await expect(pane.getByTestId('mail-send')).toBeDisabled()
  await give(page, 'paste', image('shot.png'))
  await expect(pane.getByTestId('attachment-thumb')).toHaveCount(1)
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const answer = mail.answer
    mail.answer = async () => ((mail.answer = answer), Promise.reject(new Error('The link dropped')))
  })
  await pane.getByTestId('mail-send').click()
  await expect(page.getByText(/The link dropped/)).toBeVisible()
  await expect(pane.getByTestId('attachment-thumb')).toHaveCount(1)
  await pane.getByTestId('mail-send').click()
  await expect(pane.getByTestId('attachment-thumb')).toHaveCount(0)
  await expect.poll(() => sentBody(page)).toBe(`@/tmp/attachments/${sid}/shot.png`)
})

test('a file still being attached holds back its own reply alone, and lands in it after another mail was read (#3006)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const [one, two] = [await seed(page, { from: party(sid, 'Lexer'), body: 'Which layout?' }), await seed(page, { from: party(sid, 'Lexer'), body: 'Which name?' })]
  await page.getByTestId('counter').click()
  const pane = right(page)
  await page.getByTestId(`mail-waiting-${one}`).click()
  await page.evaluate(() => {
    const { attachments } = (window as any).__mock
    const save = attachments.save
    attachments.save = async (file: unknown) => (await new Promise((go) => ((window as any).__goOn = go)), save(file))
  })
  await pane.getByTestId('mail-reply').fill('This one')
  await give(page, 'paste', image('slow.png'))
  await expect(pane.getByTestId('attachment-uploading')).toBeVisible()
  await expect(pane.getByTestId('mail-send')).toBeDisabled()
  await page.getByTestId(`mail-waiting-${two}`).click()
  await pane.getByTestId('mail-reply').fill('Lexer')
  await expect(pane.getByTestId('mail-send')).toBeEnabled()
  await expect.poll(() => page.evaluate(() => typeof (window as any).__goOn)).toBe('function')
  await page.evaluate(() => (window as any).__goOn())
  await page.getByTestId(`mail-waiting-${one}`).click()
  await expect(pane.getByTestId('attachment-thumb')).toHaveCount(1)
  await expect(pane.getByTestId('mail-send')).toBeEnabled()
})

test('a half-written reply is the mail’s: it is there again when the Inbox opens again, and another mail’s box is empty', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const first = await seed(page, { from: party(sid, 'Lexer'), body: 'First?' })
  await seed(page, { from: party(sid, 'Lexer'), body: 'Second?' })
  await page.getByTestId('counter').click()
  await right(page).getByTestId('mail-reply').fill('Half a reply')
  await page.getByTestId('inbox-backdrop').click({ position: { x: 5, y: 840 } })
  await expect(page.getByTestId('inbox')).toBeHidden()
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('mail-reply')).toHaveValue('Half a reply')
  await page.getByTestId(`mail-waiting-${first}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('First?')
  await expect(right(page).getByTestId('mail-reply')).toHaveValue('')
})

test('a half-written reply is reached from All mail once its mail is answered elsewhere, and a mail of the chain that waits comes first (#3647)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const answer = (id: string) => page.evaluate((to) => (window as any).__store.getState().answerMail(to, 'main'), id)
  const waiting = page.getByTestId('count-waiting')
  const close = async () => {
    await page.getByTestId('inbox-backdrop').click({ position: { x: 5, y: 840 } })
    await expect(page.getByTestId('inbox')).toBeHidden()
  }
  const first = await seed(page, { from: party(sid, 'Lexer'), body: 'Which branch?' })
  const openChain = async () => {
    await page.getByTestId('counter').click()
    await page.getByTestId('inbox-everything-toggle').click()
    await page.getByTestId(`mail-row-${first}`).click()
  }
  await page.getByTestId('counter').click()
  await right(page).getByTestId('mail-reply').fill('Half a reply')
  await close()
  await answer(first)
  await expect(waiting).toHaveText('0')

  await openChain()
  await expect(right(page).getByTestId('mail-reply')).toHaveValue('Half a reply')
  await expect(right(page).getByTestId('reply-strip')).toContainText('Already answered')
  await close()

  const second = await seed(page, { from: party(sid, 'Lexer'), body: 'And the tag?', replyTo: first })
  await expect(waiting).toHaveText('1')
  await openChain()
  await expect(right(page).getByTestId('mail-message').locator('[data-opened]')).toContainText('And the tag?')
  await expect(right(page).getByTestId('mail-reply')).toHaveValue('')
  await close()
  await answer(second)
  await expect(waiting).toHaveText('0')
  await openChain()
  await expect(right(page).getByTestId('mail-reply')).toHaveValue('Half a reply')
})

test('a reply to a mail that is not the newest of its chain says which one it answers (#3647)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const first = await seed(page, { from: party(sid, 'Lexer'), body: 'The first note', needsReply: false })
  const strip = right(page).getByTestId('reply-strip')
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${first}`).click()
  await right(page).getByTestId('mail-reply').fill('Half a reply')
  await expect(strip).toHaveCount(0)
  await seed(page, { from: party(sid, 'Lexer'), body: 'The second note', needsReply: false, replyTo: first })
  await expect(strip).toContainText('Reply to Lexer')
  await expect(strip).toContainText('The first note')
  await expect(strip.getByTestId('reply-strip-close')).toHaveCount(0)
  await expect(right(page).getByTestId('mail-reply')).toHaveValue('Half a reply')
  await right(page).getByTestId('mail-reply').press('Enter')
  await expect.poll(() => page.evaluate(async (id) => (await (window as any).__mock.mail.read({ id })).chain.at(-1).replyTo, first)).toBe(first)
})

test('typing in a reply box, or a row that joins the list beside it, never redraws the mail’s pane (docs/architecture.md §1.1)', async ({ page }) => {
  await countRenders(page, ['MailView', 'ReplyBox'])
  await wide(page)
  const other = await newSession(page, 'alpha', 'Cleaner')
  const sid = await newSession(page, 'alpha', 'Lexer')
  await seed(page, { from: party(sid, 'Lexer'), body: 'Keep it?' })
  await page.getByTestId('counter').click()
  const box = right(page).getByTestId('mail-reply')
  await box.click()
  await rendersSince(page)
  await box.pressSequentially('abcde')
  await expect(box).toHaveValue('abcde')
  await page.evaluate((s) => (window as any).__mock.requestApproval(s, { kind: 'command', command: 'ls -la', cwd: '/tmp/alpha' }, 'r1'), other)
  await expect(page.getByTestId(`inbox-approve-open-${other}`)).toBeVisible()
  const renders = await rendersSince(page)
  expect(renders.ReplyBox).toBeGreaterThanOrEqual(5)
  expect(renders.MailView).toBe(0)
})

test('All mail stays open as the panel changes layout: narrow, a mail opened from it covers the list, and Back finds it open', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.setViewportSize({ width: 800, height: 720 })
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: party(sid, 'Lexer'), body: 'Fixed it.', needsReply: false })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId('inbox-everything')).toHaveAttribute('data-fold', 'open')
  await page.getByTestId(`mail-row-${id}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Fixed it.')
  await page.getByTestId('pane-back').click()
  await expect(page.getByTestId('inbox-everything')).toHaveAttribute('data-fold', 'open')
})

test('↑ on the first row, the cursor on a mail, keeps the mail shown and reads it no second time', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: party(sid, 'Lexer'), body: 'Merge now?' })
  await seed(page, { from: YOU, to: party(sid, 'Lexer'), body: 'Did WebKit pass?', needsReply: false, replyTo: id })
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const read = mail.read.bind(mail)
    ;(window as any).__reads = 0
    mail.read = (...a: unknown[]) => (((window as any).__reads += 1), read(...a))
  })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Did WebKit pass?')
  const before = await page.evaluate(() => (window as any).__reads as number)
  await page.keyboard.press('k')
  await expect(right(page).getByTestId('mail-message')).toContainText('Did WebKit pass?')
  expect(await page.evaluate(() => (window as any).__reads as number)).toBe(before)
})

test('a closed Inbox opens no mail: what waits, and what arrives, is still unread when it is opened again (#3164)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const first = await seed(page, { from: party(sid, 'Lexer'), body: 'Merge now?' })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId(`mail-bubble-${first}`)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toBeHidden()
  const later = await seed(page, { from: party(sid, 'Lexer'), body: 'Which port?' })
  const held = () =>
    page.evaluate((id) => {
      const { mail, mailOpen } = (window as any).__store.getState()
      return { open: mailOpen?.mail.id ?? null, unread: mail.waiting.find((m: { id: string }) => m.id === id)?.unread }
    }, later)
  await expect.poll(async () => (await held()).unread).toBe(true)
  await painted(page)
  expect(await held()).toEqual({ open: null, unread: true })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId(`mail-bubble-${later}`)).toBeVisible()
  await expect.poll(async () => (await held()).unread).toBe(false)
})

for (const { waited, locked } of [{ waited: 60_000, locked: false }, { waited: 0, locked: true }]) test(`an approval that came ${waited} ms before the Inbox opened ${locked ? 'is locked on its card, then can be answered' : 'can be answered on its card at once'} (#3164)`, async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Cleaner')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => (window as any).__mock.requestApproval(s, { kind: 'command', command: 'ls', cwd: '/tmp/alpha' }, 'r1'), sid)
  await expect(page.getByTestId('count-waiting')).toContainText('1')
  const disabledWhenPainted = await page.evaluate(async ([id, ago]) => {
    const store = (window as any).__store
    store.setState((s: any) => ({ sessions: { ...s.sessions, [id]: { ...s.sessions[id], waitingSince: Date.now() - ago } } }))
    store.getState().toggleInbox(true)
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    return document.querySelector<HTMLButtonElement>('[data-testid="inbox-right"] [data-testid="approve-allow"]')?.disabled
  }, [sid, waited] as const)
  expect(disabledWhenPainted).toBe(locked)
  await expect(page.getByTestId('inbox-right').getByTestId('approve-allow')).toBeEnabled()
})

test('a read that failed with the cursor on its mail is tried again when the list is read again', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: party(sid, 'Lexer'), body: 'Merge now?' })
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const read = mail.read.bind(mail)
    let failed = false
    mail.read = (...a: unknown[]) => (failed ? read(...a) : ((failed = true), Promise.reject(new Error('link down'))))
  })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('toast')).toContainText('Could not open this mail')
  await expect(right(page).getByTestId(`mail-bubble-${id}`)).toBeVisible()
  const reply = await seed(page, { from: YOU, to: party(sid, 'Lexer'), body: 'Did WebKit pass?', needsReply: false, replyTo: id })
  await expect(right(page).getByTestId(`mail-bubble-${reply}`)).toContainText('Did WebKit pass?')
})

test('a message its session never got is a row with no Continue, and opening the session takes the row away (#3111)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Deploy')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => {
    const m = (window as any).__mock
    m.emit({ type: 'interruption', sessionId: s, interruption: { reason: 'interrupted', at: Date.now(), undelivered: true } })
    m.emit({ type: 'state_change', sessionId: s, state: 'waiting_input', reason: 'interrupted' })
  }, sid)
  await page.getByTestId('counter').click()
  await expect(page.getByTestId(`mail-waiting-${sid}`)).toContainText('stopped before it got your message. Send it again')
  await expect(page.locator(`[data-testid="inbox-continue-${sid}"], [data-testid="pane-continue-${sid}"]`)).toHaveCount(0)
  await page.getByTestId(`inbox-open-${sid}`).click()
  await expect(page.getByTestId('stop-note-words')).toHaveText('Stopped: message not delivered')
  await expect(page.getByTestId('stop-note-continue')).toHaveCount(0)
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
})

test('a limit over a message its session never got says both, and offers Continue (#3166)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Deploy')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => {
    const m = (window as any).__mock
    m.emit({ type: 'state_change', sessionId: s, state: 'working' })
    m.emit({ type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now(), undelivered: true } })
    m.emit({ type: 'state_change', sessionId: s, state: 'waiting_input', reason: 'interrupted' })
  }, sid)
  await page.getByTestId('counter').click()
  await expect(page.getByTestId(`mail-waiting-${sid}`)).toContainText('stopped at its usage limit. It did not get your message. Send it again')
  await page.getByTestId(`inbox-open-${sid}`).click()
  await expect(page.getByTestId('stop-note-words')).toHaveText('Stopped: usage limit · message not delivered')
  await page.getByTestId('stop-note-continue').click()
  await expect(page.getByTestId('stop-note')).toHaveCount(0)
})

test('the rows read as mail: a long name cut in the line, and every stop leads to its session (#2985)', async ({ page }) => {
  await wide(page)
  const names = ['Checkout flow: payment retries and the declined-card message for the new provider', 'Deploy', 'Docs', 'Parser', 'Search']
  const ids: string[] = []
  for (const n of names) {
    const id = await newSession(page, 'alpha')
    await page.evaluate(([s, title]) => (window as any).__mock.emit({ type: 'session_title', sessionId: s, title, auto: false }), [id, n] as const)
    ids.push(id)
  }
  const [long, deploy, docs, parser, search] = ids as [string, string, string, string, string]
  await newSession(page, 'alpha', 'In front')
  await failTurn(page, long, 'The request failed after four tries because the provider answered with a page instead of data. '.repeat(4), 'Three of four calls went through.')
  await page.evaluate(
    ([a, b, c, d, at]) => {
      const m = (window as any).__mock
      m.saveProposal({ mcp: { name: 'github', command: 'npx', args: ['github-mcp'] } })
      m.emit({ type: 'interruption', sessionId: a, interruption: { reason: 'network', at: Date.now(), gaveUpAfter: 5 } })
      m.emit({ type: 'interruption', sessionId: b, interruption: { reason: 'limit', at: Date.now(), autoContinue: { at, tries: 0 } } })
      void m.requestApproval(c, { kind: 'command', command: 'pnpm test --filter parser', cwd: '/tmp/alpha' }, 'r1')
      m.emit({ type: 'question_request', sessionId: d, requestId: 'q1', questions: [{ question: 'Which index should I keep?', header: 'Index', multiSelect: false, options: [{ label: 'Old', description: '' }, { label: 'New', description: '' }] }] })
      for (const s of [a, b]) m.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text: 'Half of it is done.' })
    },
    [deploy, docs, parser, search, new Date(2030, 0, 1, 19, 23).getTime()] as const,
  )
  await page.getByTestId('counter').click()
  await expect(inboxRows(page)).toHaveCount(6)
  await expect(page.getByTestId('count-waiting')).toHaveText('6')
  await expect(page.getByTestId('inbox-to-answer').locator('button[data-testid^="mail-waiting-"]')).toHaveCount(3)
  for (const id of [long, deploy, docs]) await expect(page.getByTestId(`inbox-open-${id}`)).toHaveText('Open session')
  const over = await inboxRows(page).evaluateAll((rows) => rows.map((r) => r.scrollWidth - r.clientWidth))
  expect(Math.max(...over)).toBeLessThanOrEqual(0)
  await page.getByTestId(`mail-waiting-${long}`).click()
  await expect(right(page).getByTestId(`mail-bubble-${long}`)).toContainText('instead of data. The request failed')
  await expect(right(page).getByTestId('last-answer')).toContainText('Three of four calls went through.')
  await expect(right(page).getByTestId(`pane-done-${long}`)).toBeVisible()
  await screenshots(page, 'inbox-lines')
  await right(page).getByTestId(`pane-done-${long}`).click()
  await expect(page.getByTestId(`mail-waiting-${long}`)).toHaveCount(0)
  await expect(page.getByTestId('count-waiting')).toHaveText('5')
})

test('in a narrow window a row opens over the list, and the list is back when the row leaves (#2985)', async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 800 })
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Deploy')
  await newSession(page, 'alpha', 'In front')
  await failTurn(page, sid)
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${sid}`).click()
  await expect(page.getByTestId('pane-back')).toBeVisible()
  await screenshots(page, 'inbox-lines-narrow')
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'state_change', sessionId: s, state: 'working' }), sid)
  await expect(page.getByTestId('pane-back')).toHaveCount(0)
  await expect(page.getByTestId('inbox-empty')).toBeVisible()
})

async function failedUnread(page: Page): Promise<string> {
  const sid = await page.evaluate(() => {
    const w = window as any
    const m = w.__mock
    const project = Object.values(w.__store.getState().projects)[0] as { id: string; path: string }
    return m.agents.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' }).then((info: any) => {
      const row = (seq: number, role: string, text: string) => ({ sessionId: info.id, seq, role, kind: 'text', payload: { text }, ts: Date.now() })
      const read = m.messages.load
      m.messages.load = (page: { sessionId: string }) =>
        page.sessionId === info.id ? new Promise((done) => (w.__releaseHistory = () => done(read(page)))) : read(page)
      m.heldMessages.set(info.id, [row(1, 'user', 'What changed?'), row(2, 'assistant', 'Two files.')])
      m.heldSessions.get(info.id).lastSeq = 2
      return info.id as string
    })
  })
  await expect.poll(() => page.evaluate((s) => !!(window as any).__store.getState().sessions[s], sid)).toBe(true)
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => {
    const m = (window as any).__mock
    m.emit({ type: 'state_change', sessionId: s, state: 'working' })
    m.emit({ type: 'error', sessionId: s, error: { code: 'internal', message: 'boom', retryable: false } })
    const w = window as any
    w.__store.setState((st: any) => ({ sessions: { ...st.sessions, [s]: { ...st.sessions[s], lastSeq: 2 } } }))
  }, sid)
  return sid
}

test('a failed turn’s answer shows its shape while the history is read, then the answer', async ({ page }) => {
  await wide(page)
  const sid = await failedUnread(page)
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${sid}`).click({ position: { x: 40, y: 12 } })
  await expect(right(page).getByTestId('last-answer-loading')).toBeAttached()
  await expect(right(page).getByTestId('last-answer-none')).toHaveCount(0)
  await page.evaluate(() => (window as any).__releaseHistory())
  await expect(right(page).getByTestId('last-answer')).toHaveText(/Two files\./)
  await expect(right(page).getByTestId('last-answer-loading')).toHaveCount(0)
})

test('a failed turn’s history read that never answers is given up on after 10s, and says so', async ({ page }) => {
  await page.clock.install()
  await wide(page)
  const sid = await failedUnread(page)
  await page.clock.pauseAt(new Date(Date.now() + 60_000))
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${sid}`).click({ position: { x: 40, y: 12 } })
  await expect(right(page).getByTestId('last-answer-loading')).toBeAttached()
  await page.clock.runFor(9_000)
  await expect(right(page).getByTestId('last-answer-loading')).toBeAttached()
  await page.clock.runFor(1_500)
  await expect(right(page).getByTestId('last-answer-failed')).toContainText('Could not load the answer')
  await expect(right(page).getByTestId('last-answer-loading')).toHaveCount(0)
})

test('a mail runs under the floating reply box, and its last bubble and its choices stop above it (#3086)', async ({ page }) => {
  await wide(page)
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: party(sid, 'Lexer'), body: Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join('\n\n'), choices: ['main', 'release'] })
  await page.getByTestId('counter').click()
  await right(page).getByTestId(`mail-ask-choices-${id}-own`).click()
  const thread = right(page).getByTestId('mail-message')
  const gap = () =>
    right(page).evaluate((pane, choice) => {
      const at = (testId: string) => pane.querySelector(`[data-testid="${testId}"]`)!.getBoundingClientRect()
      return { aboveCard: at('input-dropzone').top - at(choice).bottom, threadBelowCard: at('mail-message').bottom - at('input-dropzone').bottom }
    }, `mail-ask-choices-${id}-own`)
  const toEnd = () => thread.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await toEnd()
  await expect.poll(async () => (await gap()).aboveCard).toBeGreaterThanOrEqual(0)
  await expect.poll(async () => (await gap()).threadBelowCard).toBeGreaterThan(0)
  await right(page).getByTestId('mail-reply').fill(Array.from({ length: 5 }, (_, i) => `word ${i}`).join('\n'))
  await expect.poll(async () => (await gap()).aboveCard).toBeGreaterThanOrEqual(0)
  await thread.evaluate((el) => el.scrollTo(0, 100))
  await right(page).getByTestId('mail-reply').fill('')
  await expect.poll(async () => (await gap()).threadBelowCard).toBeGreaterThan(0)
  expect(await thread.evaluate((el) => el.scrollTop)).toBe(100)
})

test('a stopped session’s pane has each action once, in its header, and the name gives way to them in a narrow window at the largest text size (#3086)', async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 800 })
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await newSession(page, 'alpha', 'In front')
  await setTextSize(page, 1.25)
  await page.evaluate((s) => {
    const m = (window as any).__mock
    m.emit({ type: 'session_title', sessionId: s, title: 'Checkout flow: payment retries and the declined-card message', auto: false })
    m.emit({ type: 'interruption', sessionId: s, interruption: { reason: 'network', at: Date.now(), autoContinue: { attempt: 1 } } })
    m.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text: 'Half of it is done.' })
  }, sid)
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${sid}`).click({ position: { x: 40, y: 12 } })
  const header = right(page).getByTestId('pane-header-compact')
  await expect(header.getByRole('button')).toHaveText(['', 'Continue now', 'Done', 'Open session'])
  await expect(right(page).getByRole('button', { name: /Open session|Continue|Done/ })).toHaveCount(3)
  const cut = await header.evaluate((el) => {
    let free = el.getBoundingClientRect().left
    const wrong = [...el.querySelectorAll('button, h2')].filter((b) => {
      const r = b.getBoundingClientRect()
      const covered = r.left < free
      free = r.right
      const content = document.createRange()
      content.selectNodeContents(b)
      const c = content.getBoundingClientRect()
      return covered || (b.matches('button') && (r.height > 30 || c.left < r.left || c.right > r.right))
    })
    return wrong.length + (free > el.getBoundingClientRect().right ? 1 : 0)
  })
  expect(cut).toBe(0)
  await header.getByTestId(`pane-continue-${sid}`).click()
  await expect.poll(() => page.evaluate((s) => (window as any).__store.getState().chat[s]?.some((i: { kind: string }) => i.kind === 'user') ?? false, sid)).toBe(true)
})
