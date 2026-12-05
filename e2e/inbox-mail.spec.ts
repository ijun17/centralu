import { test, expect, type Page } from '@playwright/test'
import { setup, newSession } from './fixtures/control.js'

/**
 * The person's mailbox in the Inbox (design §8, docs/plans/mailbox.md §12.3 B): a mail that waits on the person's reply is a card above the
 * rows, every mail is under Everything by time, and one opened shows the mail it answers and its replies. The host is the mock
 * (`window.__mock.seedMail`); what the real host does with a reply or a Done is in agent-host's mail/person.test.ts.
 */

const PARSER = { address: 'session:mock/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const YOU = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const BOSS = { ...PARSER, address: 'session:mock/s0', sessionId: 's0', name: 'Boss' }

const seed = (page: Page, spec: Record<string, unknown>) =>
  page.evaluate((s) => (window as unknown as { __mock: { seedMail(s: Record<string, unknown>): string } }).__mock.seedMail(s), spec)

/** The host answers `mail.<method>` only when the test releases it: `__held` releases, `__calls` lists what the window asked */
const holdHost = (page: Page, method: 'answer' | 'done') =>
  page.evaluate((m) => {
    const w = window as any
    const mail = w.__store.getState().platform.mail
    const real = mail[m].bind(mail)
    w.__held = []
    w.__calls = []
    mail[m] = (...a: unknown[]) => {
      w.__calls.push(a)
      return new Promise((resolve) => w.__held.push(() => resolve(real(...a))))
    }
  }, method)
const release = (page: Page) => page.evaluate(() => (window as any).__held.forEach((r: () => void) => r()))
const calls = (page: Page) => page.evaluate(() => (window as any).__calls as unknown[][])

/** `mail.<method>` fails while `__fail` is set, as a dropped link does */
const failHost = (page: Page, method: 'answer' | 'done') =>
  page.evaluate((m) => {
    const w = window as any
    const mail = w.__store.getState().platform.mail
    const real = mail[m].bind(mail)
    w.__fail = true
    mail[m] = (...a: unknown[]) => (w.__fail ? Promise.reject(new Error('the link is down')) : real(...a))
  }, method)

/** A session's conversation shows a line for mail Centralu delivered to it (#2333) */
const mailLine = (page: Page, sessionId: string, ids: string[]) =>
  page.evaluate(
    ([s, m]) => (window as any).__mock.emit({ type: 'notice', sessionId: s, level: 'info', from: 'Centralu', label: 'mail', text: `${m.length} messages from a session of your project`, mail: m.map((messageId: string) => ({ messageId })) }),
    [sessionId, ids] as const,
  )

test('Mail: a mail waiting on the person counts, is a card, opens, and takes the person’s reply as theirs', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'main or release?' })

  await expect(page.getByTestId('count-waiting')).toHaveText('1')
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox-list')).toBeVisible()
  await expect(page.getByTestId('inbox-empty')).toHaveCount(0)
  await expect(page.getByTestId(`mail-ask-${id}`)).toContainText('main or release?')
  await expect(page.getByTestId(`mail-ask-${id}`)).toContainText('Parser asks you')

  await page.getByTestId(`mail-open-${id}`).click()
  await expect(page.getByTestId('mail-view')).toBeVisible()
  await expect(page.getByTestId('mail-message-mail')).toContainText('main or release?')
  // Read, but still waiting for a reply: it stays counted until it is answered
  await expect(page.getByTestId('count-waiting')).toHaveText('1')
  await expect(page.getByTestId('mail-reply')).toHaveAttribute('placeholder', 'Reply')
  await expect(page.getByTestId('mail-reply')).toHaveAttribute('aria-label', 'Your reply')

  await page.getByTestId('mail-reply').fill('the release branch')
  await page.getByTestId('mail-send').click()
  await expect(page.getByTestId('mail-message-reply')).toContainText('the release branch')
  await expect(page.getByTestId('mail-message-reply')).toContainText('You')
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await expect(page.getByTestId('mail-view-state')).toHaveText('Answered')
  await expect(page.getByTestId('mail-reply')).toHaveValue('')
  // Answered, Done has nothing left to take off: it folds away
  await expect(page.getByTestId('mail-done')).toHaveCount(0)

  // Esc goes back to the list, not out of the inbox
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('mail-view')).toHaveCount(0)
  await expect(page.getByTestId('inbox')).toBeVisible()
})

test('Mail: a mail with choices lists them, a press answers once with its number, however often it is pressed, and locks the list (#1630)', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now', 'Ask me again'] })
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-open-${id}`).click()

  await expect(page.getByTestId('mail-choices')).toContainText('Choose one')
  await expect(page.getByTestId('mail-choices-2')).toContainText('2.Switch now')
  await holdHost(page, 'answer')
  await page.getByTestId('mail-choices-2').click()
  await expect(page.getByTestId('mail-choices-1')).toBeDisabled()
  await page.getByTestId('mail-choices-1').click({ force: true })
  expect(await calls(page)).toEqual([[id, 'Switch now', 2]])
  await release(page)
  await expect(page.getByTestId('mail-message-reply')).toContainText('Switch now')
  // Said what was chosen; no row takes another press, and the picked one stays lit
  await expect(page.getByTestId('mail-choices-label')).toHaveText('You chose')
  for (const n of [1, 2, 3]) await expect(page.getByTestId(`mail-choices-${n}`)).toBeDisabled()
  await expect(page.getByTestId('mail-choices-2')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('mail-choices-1')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('mail-message-reply')).toHaveCount(1)
})

test('Mail: words in the reply box answer a mail with choices too, picking none of them, and the list says it was answered', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-open-${id}`).click()
  await page.getByTestId('mail-reply').fill('Neither: ask the owner')
  await page.getByTestId('mail-send').click()
  await expect(page.getByTestId('mail-message-reply')).toContainText('Neither: ask the owner')
  await expect(page.getByTestId('mail-choices-label')).toHaveText('Answered')
  await expect(page.getByTestId('mail-choices-1')).toBeDisabled()
  await expect(page.getByTestId('mail-choices-1')).toHaveAttribute('aria-pressed', 'false')
})

test('Mail: an opened mail shows the mail it answers above it and the replies to it under it', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: YOU, to: PARSER, body: 'Port the lexer.' })
  const report = await seed(page, { from: PARSER, body: 'Ported. Merge it?', replyTo: asked })
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-open-${report}`).click()
  await expect(page.getByTestId('mail-message-answers')).toContainText('Port the lexer.')
  await expect(page.getByTestId('mail-message-mail')).toContainText('Ported. Merge it?')
  await page.getByTestId('mail-back').click()
  // The person's own mail, opened from Everything: the reply under it, and no reply box (a reply is to mail sent to them)
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${asked}`).click()
  await expect(page.getByTestId('mail-message-reply')).toContainText('Ported. Merge it?')
  await expect(page.getByTestId('mail-reply')).toHaveCount(0)
})

test('Inbox: Done on a card takes the mail off Waiting on you without a reply, and a failed Done says why (design §8)', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'main or release?' })
  await page.getByTestId('counter').click()
  await failHost(page, 'done')
  await page.getByTestId(`mail-done-${id}`).click()
  await expect(page.getByTestId('toast')).toContainText('Could not mark that done: the link is down')
  await expect(page.getByTestId(`mail-ask-${id}`)).toBeVisible()
  await page.evaluate(() => ((window as any).__fail = false))
  await page.getByTestId(`mail-done-${id}`).click()
  await expect(page.getByTestId(`mail-ask-${id}`)).toHaveCount(0)
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await expect(page.getByTestId('mail-view')).toHaveCount(0)
  // Still under Everything, with no reply and no mark
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId(`mail-state-${id}`)).toHaveText('')
})

test('Inbox: a mail waiting on the person is a card above the rows, a pick answers it without opening, and the card leaves (#2229)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  const card = page.getByTestId(`mail-ask-${asked}`)
  await expect(card).toContainText('Parser asks you')
  await expect(page.getByTestId(`mail-state-${asked}`)).toHaveText('Waiting on you')
  // The badge's edge is solid while the answer waits
  await expect(page.getByTestId('counter')).toHaveAttribute('data-edge', 'question')
  await page.getByTestId(`mail-ask-choices-${asked}-2`).click()
  await expect(card).toHaveCount(0)
  await expect(page.getByTestId('mail-view')).toHaveCount(0)
  await expect(page.getByTestId('counter')).not.toHaveAttribute('data-edge', 'question')
})

test('Inbox: words written on a card answer that mail, picking none of its choices, and the card leaves (#2327)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  const card = page.getByTestId(`mail-ask-${asked}`)
  const field = page.getByTestId(`mail-ask-answer-${asked}`)
  await expect(page.getByTestId(`mail-ask-send-${asked}`)).toBeDisabled()
  await holdHost(page, 'answer')
  await field.fill('Neither: ask the owner, option ')
  // A number typed in the field is a word, not a pick: the list's keys are off while a field has the keyboard
  await field.press('2')
  await expect(field).toHaveValue('Neither: ask the owner, option 2')
  await expect(page.getByTestId(`mail-ask-choices-${asked}-label`)).toHaveText('Choose one')
  expect(await calls(page)).toEqual([])
  await field.press('End')
  await page.keyboard.type(' breaks the tests')
  await field.press('Enter')
  // One answer: the choices lock and say so, and the words cannot be sent twice
  await expect(page.getByTestId(`mail-ask-choices-${asked}-label`)).toHaveText('Answered')
  await expect(page.getByTestId(`mail-ask-choices-${asked}-1`)).toBeDisabled()
  await expect(page.getByTestId(`mail-ask-send-${asked}`)).toBeDisabled()
  await field.press('Enter')
  expect(await calls(page)).toEqual([[asked, 'Neither: ask the owner, option 2 breaks the tests', 0]])
  await release(page)
  await expect(card).toHaveCount(0)
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${asked}`).click()
  await expect(page.getByTestId('mail-message-reply')).toContainText('Neither: ask the owner')
  await expect(page.getByTestId('mail-choices-label')).toHaveText('Answered')
  await expect(page.getByTestId('mail-choices-2')).toHaveAttribute('aria-pressed', 'false')
})

test('Inbox: a card without choices takes the answer in words alone, and a refused answer keeps them with the reason (#2327)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'Should it say what changed, or why?' })
  await page.getByTestId('counter').click()
  const card = page.getByTestId(`mail-ask-${asked}`)
  await expect(page.getByTestId(`mail-ask-choices-${asked}`)).toHaveCount(0)
  await failHost(page, 'answer')
  const field = page.getByTestId(`mail-ask-answer-${asked}`)
  await field.fill('Why, in one line')
  await page.getByTestId(`mail-ask-send-${asked}`).click()
  await expect(page.getByTestId('toast')).toContainText('the link is down')
  await expect(field).toHaveValue('Why, in one line')
  await expect(field).not.toHaveAttribute('readonly')
  await expect(card).toBeVisible()
  await page.evaluate(() => ((window as any).__fail = false))
  await page.getByTestId(`mail-ask-send-${asked}`).click()
  await expect(card).toHaveCount(0)
})

test('Inbox: the Enter that finishes a syllable in a card’s field does not send the answer (#2327)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'Should it say what changed, or why?' })
  await page.getByTestId('counter').click()
  await page.evaluate(() => {
    const w = window as any
    const mail = w.__store.getState().platform.mail
    const real = mail.answer.bind(mail)
    w.__count = 0
    mail.answer = (...a: unknown[]) => {
      w.__count++
      return real(...a)
    }
  })
  const field = page.getByTestId(`mail-ask-answer-${asked}`)
  await field.fill('안녕')
  // The keystroke that commits a composition carries `isComposing`: it is the input method's (composition.spec.ts)
  await page.evaluate(async (id) => {
    const el = document.querySelector(`[data-testid="mail-ask-answer-${CSS.escape(id)}"]`) as HTMLInputElement
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
  }, asked)
  expect(await page.evaluate(() => (window as any).__count)).toBe(0)
  await expect(field).toHaveValue('안녕')
  await expect(page.getByTestId(`mail-ask-${asked}`)).toBeVisible()
  // The Enter after the composition sends
  await field.press('Enter')
  await expect(page.getByTestId(`mail-ask-${asked}`)).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__count)).toBe(1)
})

test('Inbox: while a pick on a card is on its way, its words wait: the field takes no answer of its own (#2327)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  await holdHost(page, 'answer')
  const field = page.getByTestId(`mail-ask-answer-${asked}`)
  await field.fill('words of my own')
  await page.getByTestId(`mail-ask-choices-${asked}-2`).click()
  await expect(page.getByTestId(`mail-ask-choices-${asked}-label`)).toHaveText('You chose')
  await expect(page.getByTestId(`mail-ask-send-${asked}`)).toBeDisabled()
  await expect(page.getByTestId(`mail-done-${asked}`)).toBeDisabled()
  await field.press('Enter')
  expect(await calls(page)).toHaveLength(1)
  await release(page)
  await expect(page.getByTestId(`mail-ask-${asked}`)).toHaveCount(0)
})

test('Inbox: the number keys pick a choice on the card the keyboard is on, never on the one under the pointer (#2229)', async ({ page }) => {
  await setup(page)
  const under = await seed(page, { from: PARSER, body: 'Ship it?', choices: ['Yes', 'No'] })
  const asked = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId(`mail-ask-${asked}`)).toBeVisible()
  // The hint names the keys while the selected card has choices
  await expect(page.getByTestId('inbox')).toContainText('1-2 Choose')
  // The pointer rests on the other card; the key still answers the selected one (the top, where the cursor opened)
  await page.getByTestId(`mail-ask-${under}`).hover()
  await page.keyboard.press('2')
  await expect(page.getByTestId(`mail-ask-${asked}`)).toHaveCount(0)
  await expect(page.getByTestId(`mail-ask-${under}`)).toBeVisible()
  await expect(page.getByTestId(`mail-ask-choices-${under}-1`)).toBeEnabled()
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${asked}`).click()
  await expect(page.getByTestId('mail-message-reply')).toContainText('Switch now')
  await expect(page.getByTestId('mail-choices-2')).toHaveAttribute('aria-pressed', 'true')
})

test('Inbox: D on a card opens the mail and takes nothing off: a mail is answered or set aside by its own button, not by a key (#2233)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId(`mail-ask-${asked}`)).toBeVisible()
  await page.keyboard.press('d')
  await expect(page.getByTestId('mail-view')).toBeVisible()
  await expect(page.getByTestId('mail-view-state')).toHaveText('Waiting on you')
  await expect(page.getByTestId('mail-reply')).toBeVisible()
})

test('Inbox: a mail read but not answered stays a card, and each mail that waits is a card of its own (#2233, design §8)', async ({ page }) => {
  await setup(page)
  const first = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  const second = await seed(page, { from: BOSS, body: 'Keep the old format?', choices: ['Keep it', 'Switch now'], replyTo: first })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('count-waiting')).toHaveText('2')
  // Newest first, one card each, the reply among them
  expect(await page.locator('[data-testid^="mail-ask-"]').first().getAttribute('data-testid')).toBe(`mail-ask-${second}`)
  // Opened and left again: read, and still waiting on an answer, so still a card above the rows
  await page.getByTestId(`mail-open-${first}`).click()
  await page.getByTestId('mail-back').click()
  await expect(page.getByTestId(`mail-ask-${first}`)).toBeVisible()
  await expect(page.getByTestId('count-waiting')).toHaveText('2')
  // Answering one leaves the other as it was, its choices open
  await page.getByTestId(`mail-ask-choices-${second}-2`).click()
  await expect(page.getByTestId(`mail-ask-${second}`)).toHaveCount(0)
  await expect(page.getByTestId(`mail-ask-choices-${first}-1`)).toBeEnabled()
  await expect(page.getByTestId('count-waiting')).toHaveText('1')
})

// #1772: however much mail there is, the panel stays inside the window and the mail scrolls inside it
test('Mail: a pile of mail scrolls inside the panel, and nothing else on screen moves', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 1100, height: 560 })
  for (let i = 0; i < 24; i++) await seed(page, { from: PARSER, body: `Question ${i}` })
  const frame = () =>
    page.evaluate(() => {
      const box = (id: string) => {
        const r = document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect()
        return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null
      }
      const doc = document.scrollingElement!
      return { counter: box('counter'), doc: { top: doc.scrollTop, height: doc.scrollHeight, view: window.innerHeight }, inbox: box('inbox') }
    })
  const before = await frame()
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox-list')).toBeVisible()

  const after = await frame()
  // The panel ends inside the window, the page itself does not scroll, and the top bar stays where it was
  expect(after.inbox!.y + after.inbox!.h).toBeLessThanOrEqual(after.doc.view)
  expect(after.doc.height).toBeLessThanOrEqual(after.doc.view)
  expect(after.doc.top).toBe(0)
  expect(after.counter).toEqual(before.counter)
  // The list is what scrolls: it holds more than it shows, and the header above it stays
  const list = page.getByTestId('inbox-list')
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
})

// #2213: with nothing waiting on the person the list says so; every mail is under Everything, folded, newest first
test('Inbox: with no mail waiting, the list says nothing waits and keeps every mail under Everything, newest first', async ({ page }) => {
  await setup(page)
  const older = await seed(page, { from: PARSER, body: 'Fixed it.', needsReply: false })
  const newer = await seed(page, { from: BOSS, body: 'Drafted the notes.', needsReply: false })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox-empty')).toContainText('Nothing waiting')
  await expect(page.getByTestId('inbox-everything-toggle')).toContainText('Everything')
  await expect(page.getByTestId('inbox-everything-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId(`mail-row-${older}`)).toHaveCount(0)
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId('inbox-everything')).toHaveAttribute('data-fold', 'open')
  const y = async (testId: string) => (await page.getByTestId(testId).boundingBox())!.y
  expect(await y(`mail-row-${newer}`)).toBeLessThan(await y(`mail-row-${older}`))
  // Unread until opened
  await expect(page.getByTestId(`mail-row-${older}`).getByLabel('Unread')).toHaveCount(1)
  await page.getByTestId(`mail-row-${older}`).click()
  await page.getByTestId('mail-back').click()
  await expect(page.getByTestId(`mail-row-${older}`).getByLabel('Unread')).toHaveCount(0)
})

// #2213 follow-up: one cursor over the one list. It takes the top row when the list opens and stays on that row as waits arrive above
// it; ↑ and ↓ stop on the cards too, and ↵ opens the row it is on, a mail as well as a session
test('Inbox: the cursor takes the top row on open, follows it as rows arrive, and walks the cards too', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const done = async (id: string) =>
    page.evaluate((sid) => {
      const m = (window as any).__mock
      m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: 'done, over to you' })
      m.emit({ type: 'turn_complete', sessionId: sid })
    }, id)
  const older = await newSession(page, 'alpha', 'older task')
  await done(older)
  const asked = await seed(page, { from: PARSER, body: 'main or release?' })
  await page.getByTestId('counter').click()
  // A card is the row itself; a session's row holds its button
  const cursorOn = (testId: string) => expect(page.locator(`[data-cursor][data-testid="${testId}"], [data-cursor] [data-testid="${testId}"]`)).toHaveCount(1)
  // A card goes first (#2229): the cursor is on it
  await cursorOn(`mail-ask-${asked}`)

  // A wait arrives: the cursor stays on the card
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toBeHidden()
  const newer = await newSession(page, 'alpha', 'newer task')
  await done(newer)
  await page.getByTestId('counter').click()
  await cursorOn(`mail-ask-${asked}`)
  await page.keyboard.press('j')
  await cursorOn(`inbox-item-${newer}`)
  await page.keyboard.press('j')
  await cursorOn(`inbox-item-${older}`)
  await page.keyboard.press('k')
  await page.keyboard.press('k')
  await cursorOn(`mail-ask-${asked}`)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('mail-view')).toBeVisible()
})

// #2258 item 3 (owner 2026-11-14, option A): the other party's live state before its name, only when it says something
test('Mail: a row and a card show the dot of a session that is working, has an error or waits on an approval, and none for one that is idle', async ({ page }) => {
  await setup(page)
  const working = await seed(page, { from: YOU, to: { ...PARSER, state: 'working' }, body: 'Translate the guide' })
  const idle = await seed(page, { from: YOU, to: { ...PARSER, sessionId: 's2', name: 'Styles', state: 'idle' }, body: 'Rename the tokens' })
  const asked = await seed(page, { from: { ...PARSER, sessionId: 's3', name: 'Tests', state: 'error' }, body: 'main or release?' })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId(`mail-people-${working}`).getByTestId('dot-working')).toBeVisible()
  await expect(page.getByTestId(`mail-people-${idle}`)).toContainText('Styles')
  await expect(page.getByTestId(`mail-people-${idle}`).locator('[data-testid^="dot-"]')).toHaveCount(0)
  await expect(page.getByTestId(`mail-ask-from-${asked}`).getByTestId('dot-error')).toBeVisible()
  await expect(page.getByTestId(`mail-people-${working}`).locator('[data-testid^="dot-"]')).toHaveCount(1)
})

// #2258: on a crowded row the mail's line gives up its width before the names do
test('Mail: a crowded row cuts the mail’s line, not the names', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const row = await seed(page, {
    from: { ...PARSER, sessionId: 's5', name: 'release', state: 'waiting_approval' },
    needsReply: false,
    body: 'Sign the Mac build with the new certificate, then tell the release session which identity it used and where the notarized build is.',
  })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  const cut = (id: string) => page.getByTestId(id).evaluate((el) => el.scrollWidth > el.clientWidth)
  await expect(page.getByTestId(`mail-subject-${row}`)).toBeVisible()
  expect(await cut(`mail-subject-${row}`)).toBe(true)
  expect(await cut(`mail-people-${row}`)).toBe(false)
  await expect(page.getByTestId(`mail-people-${row}`)).toContainText('release')
})

// A line longer than the panel is cut in both lists, never a wider row: the two lists share one grid cell for the switch's fade, whose column is the panel's
// width (an `auto` one grew to the widest line, and a long command on an approval row then measured as fitting, #683)
test('Mail and Tasks: a line longer than the panel is cut, and neither list grows wider than the panel', async ({ page }) => {
  await setup(page)
  const LONG = 'Move the release signing, the notarization and the upload of every platform build to the new pipeline, and say which identity each used'
  const row = await seed(page, { from: PARSER, body: LONG, needsReply: false })
  await page.evaluate(
    (s) => (window as unknown as { __mock: { seedTask(s: Record<string, unknown>): string } }).__mock.seedTask(s),
    { subject: LONG, owner: { ...PARSER, sessionId: 's9', name: 'Lead', address: 'session:mock/s9' }, assignee: PARSER, state: 'running' },
  )
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth
  const widerThanPanel = (testId: string) =>
    page.getByTestId(testId).evaluate((el) => el.getBoundingClientRect().width > (document.querySelector('[data-testid="inbox"]')?.clientWidth ?? 0) + 1)
  await expect(page.getByTestId(`mail-subject-${row}`)).toBeVisible()
  expect(await page.getByTestId(`mail-subject-${row}`).evaluate(cut)).toBe(true)
  expect(await widerThanPanel('inbox-list')).toBe(false)
  await page.getByTestId('inbox-tab-tasks').click()
  const subject = page.getByTestId('inbox-tasks').locator('[data-testid^="task-subject-"]')
  await expect(subject).toBeVisible()
  expect(await subject.evaluate(cut)).toBe(true)
  expect(await widerThanPanel('inbox-tasks')).toBe(false)
})

// #1577 (owner 2026-11-14, option C): Waiting | Tasks inside the Inbox, the host's work grouped by who acts next
test('Tasks: the switch lists the host’s work by who acts next, opens a mail between sessions to read, and folds Done', async ({ page }) => {
  await setup(page)
  const LEAD = { ...PARSER, sessionId: 's9', name: 'Lead', address: 'session:mock/s9' }
  const seedTask = (spec: Record<string, unknown>) =>
    page.evaluate((s) => (window as unknown as { __mock: { seedTask(s: Record<string, unknown>): string } }).__mock.seedTask(s), spec)
  await seedTask({ subject: 'Which branch?', owner: PARSER, assignee: YOU })
  const between = await seedTask({ subject: 'Port the docs', owner: LEAD, assignee: PARSER, state: 'running', body: 'Translate the guide' })
  await seedTask({ subject: 'Fix the sidebar fold', owner: LEAD, assignee: PARSER, state: 'released' })
  await seedTask({ subject: 'Cache headers', owner: YOU, assignee: PARSER, state: 'done', outcome: 'reported' })

  // A host with more open work than it lists says so (`capped`)
  await page.evaluate(() => ((window as unknown as { __mock: { mockMail: { tasksCapped: number | null } } }).__mock.mockMail.tasksCapped = 2000))
  // The host's first answer is held back: the switch shows no count before it, as the list draws nothing then
  await page.evaluate(() => {
    type Held = { __mock: { mail: { tasks: () => Promise<unknown> } }; __answerTasks?: () => void }
    const w = window as unknown as Held
    const real = w.__mock.mail.tasks
    w.__mock.mail.tasks = () =>
      new Promise((resolve) => {
        w.__answerTasks = () => {
          w.__mock.mail.tasks = real
          resolve(real())
        }
      })
  })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox-tab-tasks')).toHaveText('Tasks')
  await expect(page.getByTestId('inbox-tasks-count')).toHaveCount(0)
  await page.waitForFunction(() => typeof (window as unknown as { __answerTasks?: unknown }).__answerTasks === 'function')
  await page.evaluate(() => (window as unknown as { __answerTasks: () => void }).__answerTasks())
  await expect(page.getByTestId('inbox-tasks-count')).toHaveText('3')
  await page.getByTestId('inbox-tab-tasks').click()
  await expect(page.getByTestId('tasks-needs-you')).toContainText('Which branch?')
  await expect(page.getByTestId('tasks-waiting-on-others')).toContainText('Port the docs')
  await expect(page.getByTestId('tasks-unassigned')).toContainText('Fix the sidebar fold')
  // Done is folded until pressed
  await expect(page.getByTestId('tasks-done-toggle')).toContainText('Done1')
  await expect(page.getByText('Cache headers')).toHaveCount(0)

  // The keys walk the rows: the cursor starts on Needs you, ↓ goes to the work between sessions, ↵ opens its mail to read and nothing more
  // On Tasks: Waiting, with its card for the same mail, fades out in place (design-system §9)
  const cursor = page.getByTestId('inbox-tasks').locator('[data-cursor]')
  await expect(cursor).toContainText('Which branch?')
  await page.keyboard.press('ArrowDown')
  await expect(cursor).toContainText('Port the docs')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('mail-view')).toBeVisible()
  await expect(page.getByTestId('mail-message-mail')).toContainText('Translate the guide')
  await expect(page.getByTestId('mail-reply')).toHaveCount(0)
  await expect(page.getByTestId('mail-done')).toHaveCount(0)
  // Back on the list, Done unfolds when pressed (↵ on a focused button presses the button, as on Waiting)
  await page.getByTestId('mail-back').click()
  await page.getByTestId('tasks-done-toggle').click()
  await expect(page.getByTestId('tasks-done')).toContainText('Cache headers')
  // A done task reads like read mail (ink-muted), and the list says where it stops
  await expect(page.getByTestId('tasks-done').locator('[data-testid^="task-subject-"]')).toHaveClass(/text-ink-muted/)
  await expect(page.getByTestId('tasks-capped')).toHaveText('Showing the newest 2,000 open tasks.')
  // The switch back: Tasks fades out in place while Waiting comes in (design-system §9), then goes
  const leaving = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        document.querySelector<HTMLElement>('[data-testid="inbox-tab-waiting"]')?.click()
        requestAnimationFrame(() => resolve(document.querySelector('[data-testid="inbox-tasks"]')?.closest('.cc-fade-out') != null))
      }),
  )
  expect(leaving).toBe(true)
  await expect(page.getByTestId('inbox-tasks')).toHaveCount(0)
  // Mail between sessions is not the person's own: it is not under Everything
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId(`mail-row-${between}`)).toHaveCount(0)
  // The Inbox opens on Waiting again
  await page.keyboard.press('Escape')
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox-tab-waiting')).toHaveAttribute('aria-checked', 'true')
})

test('Tasks: the arrow keys move along the switch and stay on it, both ways', async ({ page }) => {
  await setup(page)
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-tab-waiting').focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByTestId('inbox-tab-tasks')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('inbox-tab-tasks')).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByTestId('inbox-tab-waiting')).toHaveAttribute('aria-checked', 'true')
})

/** A mail from Boss to session `sid`, as Centralu delivered it into its conversation */
const toSession = (page: Page, sid: string, body: string) => seed(page, { from: BOSS, to: { ...PARSER, address: `session:mock/${sid}`, sessionId: sid, name: 'Worker' }, body, needsReply: false })

test('A mail line in a conversation folds open to the mails it delivered, reads them once, and leads to the mail in the Inbox (#2333)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  const id = await toSession(page, sid, 'The draft is ready.\nPick Fixes or Changes for the theme fix.')
  await mailLine(page, sid, [id, 'mock.m_gone'])
  // An older host's line, and a row stored before: no mail named, so it does not fold
  await page.evaluate((s: string) => (window as any).__mock.emit({ type: 'notice', sessionId: s, level: 'info', from: 'Centralu', label: 'mail', text: '✉ 1 message, from Centralu' }), sid)
  await expect(page.getByText('1 message, from Centralu')).toBeVisible()
  await expect(page.getByTestId('mark-toggle')).toHaveCount(1)
  // Every read of a mail the window makes, to see the line reads once (#2333 review)
  await page.evaluate(() => {
    const mail = (window as any).__mock.mail
    const read = mail.read.bind(mail)
    ;(window as any).__reads = 0
    mail.read = (...a: unknown[]) => (((window as any).__reads += 1), read(...a))
  })

  const toggle = page.locator('[data-mark="mail"]').getByTestId('mark-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('mark-folded')).toHaveAttribute('data-fold', 'open')
  const shown = page.getByTestId('mail-line-message')
  await expect(shown).toHaveCount(1)
  await expect(shown).toContainText('Boss')
  await expect(shown).toContainText('The draft is ready.')
  await expect(page.getByTestId('mail-line-gone')).toHaveText('1 message is no longer kept')

  await page.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('mark-folded')).toHaveCount(0)
  // Opened again, it shows what it read: no second read (one for each mail named)
  await toggle.click()
  await expect(shown).toHaveCount(1)
  expect(await page.evaluate(() => (window as any).__reads as number)).toBe(2)
  await page.getByTestId('mail-line-inbox').click()
  await expect(page.getByTestId('mail-view')).toBeVisible()
  await expect(page.getByTestId('mail-message-mail')).toContainText('The draft is ready.')
})

test('A button inside a fold that is opening stays where it ends when focus brings it into view, so a press there lands on it (#2407)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await mailLine(page, sid, [await toSession(page, sid, 'The draft is ready.')])
  // Read once and folded again, so the next opening shows the mails from its first frame
  const toggle = page.locator('[data-mark="mail"]').getByTestId('mark-toggle')
  await toggle.click()
  await expect(page.getByTestId('mark-folded')).toHaveAttribute('data-fold', 'open')
  await toggle.click()
  await expect(page.getByTestId('mark-folded')).toHaveCount(0)

  /*
   * Opened and brought into view before any frame is drawn (React commits a click in a microtask): by focus, as Chromium
   * scrolls for it, and by scrolling, as a pointer's tool does (WebKit's focus does not). A box that scrolls moves it up.
   */
  const during = await toggle.evaluate(async (el) => {
    ;(el as HTMLElement).click()
    const find = () => document.querySelector<HTMLElement>('[data-testid="mail-line-inbox"]')
    for (let i = 0; i < 10 && !find(); i++) await Promise.resolve()
    const button = find()
    if (!button) throw new Error('Open in Inbox was not drawn')
    button.focus()
    button.scrollIntoView({ block: 'nearest' })
    const r = button.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, fold: document.querySelector('[data-testid="mark-folded"]')?.getAttribute('data-fold') }
  })
  expect(during.fold).toBe('opening')
  await expect(page.getByTestId('mark-folded')).toHaveAttribute('data-fold', 'open')
  const after = await page.getByTestId('mail-line-inbox').evaluate((b) => b.getBoundingClientRect().y + b.getBoundingClientRect().height / 2)
  expect(Math.abs(after - during.y)).toBeLessThan(1)
  await page.mouse.click(during.x, during.y)
  await expect(page.getByTestId('mail-view')).toBeVisible()
})

test('A mail line cuts a long body at six lines inside the bubble: the seventh line does not show in the padding under the sixth', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  // Ten lines, with a blank one among them, so the cut has more than six lines to hide
  const body = Array.from({ length: 10 }, (_, i) => (i === 3 ? '' : `Line ${i + 1} of the draft`)).join('\n')
  await mailLine(page, sid, [await toSession(page, sid, body)])
  await page.locator('[data-mark="mail"]').getByTestId('mark-toggle').click()
  await expect(page.getByTestId('mark-folded')).toHaveAttribute('data-fold', 'open')
  const shown = page.getByTestId('mail-line-message')
  await expect(shown).toContainText('Line 1 of the draft')

  // Found by what it does (the element that clamps), not by its place, so a clamp put back on the padded bubble is the one measured
  const measure = await shown.evaluate((root) => {
    const clamped = [root, ...root.querySelectorAll('*')].find((el) => getComputedStyle(el).webkitLineClamp === '6')
    if (!clamped) return null
    const style = getComputedStyle(clamped)
    const px = (v: string) => Number.parseFloat(v)
    // The bubble: the nearest box around the text that has a border, which is the clamped element itself when it carries the look
    let bubble: Element = clamped
    while (bubble !== root && px(getComputedStyle(bubble).borderTopWidth) === 0) bubble = bubble.parentElement as Element
    const b = getComputedStyle(bubble)
    const inner = clamped.getBoundingClientRect()
    const outer = bubble.getBoundingClientRect()
    return {
      overflowing: clamped.scrollHeight > clamped.clientHeight,
      paddingY: px(style.paddingTop) + px(style.paddingBottom),
      lineHeight: px(style.lineHeight),
      shown: inner.height,
      bubblePaddingBottom: px(b.paddingBottom),
      // What is left under the clamped text inside the bubble, past its border
      gapBelow: outer.bottom - px(b.borderBottomWidth) - inner.bottom,
    }
  })
  expect(measure).not.toBeNull()
  // The body is longer than six lines, so the clamp is cutting something
  expect(measure!.overflowing).toBe(true)
  // The clamp hides at its padding edge, so any padding of its own is where the next line shows
  expect(measure!.paddingY).toBe(0)
  expect(Math.abs(measure!.shown - 6 * measure!.lineHeight)).toBeLessThan(1)
  // The bubble keeps its own padding under the text
  expect(measure!.bubblePaddingBottom).toBeGreaterThan(0)
  expect(Math.abs(measure!.gapBelow - measure!.bubblePaddingBottom)).toBeLessThan(1)
})

test('A mail line keeps the bubble of a long unbroken word inside its column, at a narrow width and a large text size', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await mailLine(page, sid, [await toSession(page, sid, `${'x'.repeat(300)}\nand more words after it`)])
  await page.evaluate(() => (document.documentElement.style.fontSize = '24px'))
  await page.locator('[data-mark="mail"]').getByTestId('mark-toggle').click()
  const shown = page.getByTestId('mail-line-message')
  await expect(shown).toContainText('and more words after it')
  // The bubble is the box with the border: an unbroken word lowers no minimum width unless the text may break anywhere, and the bubble then widens to the word and runs off the left edge
  const box = await shown.evaluate((root) => {
    const bubble = [...root.children].find((el) => Number.parseFloat(getComputedStyle(el).borderTopWidth) > 0)!
    const b = bubble.getBoundingClientRect()
    const column = root.getBoundingClientRect()
    return { left: b.left, right: b.right, columnLeft: column.left, columnRight: column.right }
  })
  expect(box.left).toBeGreaterThanOrEqual(box.columnLeft - 1)
  expect(box.right).toBeLessThanOrEqual(box.columnRight + 1)
  // Not past the left edge, where it ran to. (The column's right edge itself sits past a 360 px window, the sidebar taking its share: not this line's)
  expect(box.left).toBeGreaterThanOrEqual(0)
})

// The cursor's place follows its row as rows arrive above it, so a row that is done hands the cursor to its neighbour, not to the new top row
test('Inbox: a wait arriving above the cursor, then the cursor row done: the cursor lands on that row neighbour', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const done = async (id: string) =>
    page.evaluate((sid) => {
      const m = (window as any).__mock
      m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: 'done, over to you' })
      m.emit({ type: 'turn_complete', sessionId: sid })
    }, id)
  const oldest = await newSession(page, 'alpha', 'oldest task')
  await done(oldest)
  const middle = await newSession(page, 'alpha', 'middle task')
  await done(middle)
  const arriving = await newSession(page, 'alpha', 'arriving task')
  await page.getByTestId('counter').click()
  const cursorOn = (id: string) => expect(page.locator('[data-cursor]').getByTestId(`inbox-item-${id}`)).toHaveCount(1)
  await cursorOn(middle)
  await done(arriving)
  await expect(page.getByTestId(`inbox-item-${arriving}`)).toBeVisible()
  await cursorOn(middle)
  // The cursor row is done: the row at its place (the oldest), not the wait that arrived on top
  await page.keyboard.press('d')
  await cursorOn(oldest)
})

test('Tasks: a host older than Tasks lists none, and Waiting works as before', async ({ page }) => {
  await setup(page)
  await page.evaluate(() => ((window as unknown as { __mock: { mockMail: { knowsTasks: boolean } } }).__mock.mockMail.knowsTasks = false))
  await seed(page, { from: PARSER, body: 'main or release?' })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox-count')).toHaveText('1')
  await page.getByTestId('inbox-tab-tasks').click()
  await expect(page.getByTestId('inbox-tasks-empty')).toHaveText('No tasks')
})

// #2268: on a hub, a linked machine whose tasks could not be read is named under the list, folding in and out (design-system §9)
test('Tasks: a machine that could not be reached is named under the list, and the line folds in and out', async ({ page }) => {
  await setup(page)
  type Mock = { __mock: { seedTask(s: Record<string, unknown>): string; mockMail: { tasksUnreached: { machineId: string; name: string }[] } } }
  const LEAD = { ...PARSER, sessionId: 's9', name: 'Lead', address: 'session:mock/s9' }
  const seedTask = (subject: string) => page.evaluate((s) => (window as unknown as Mock).__mock.seedTask(s), { subject, owner: LEAD, assignee: PARSER, state: 'running' })
  const unreached = (machines: { machineId: string; name: string }[]) =>
    page.evaluate((m) => ((window as unknown as Mock).__mock.mockMail.tasksUnreached = m), machines)
  await seedTask('Port the docs')
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-tab-tasks').click()
  await expect(page.getByTestId('inbox-tasks').locator('[data-testid^="task-subject-"]')).toHaveCount(1)
  await expect(page.getByTestId('tasks-unreached')).toHaveCount(0)

  // The next read names the machine: the line folds in and settles open
  await unreached([{ machineId: 'm1', name: 'Build box' }])
  await seedTask('Cache headers')
  const line = page.getByTestId('tasks-unreached')
  await expect(line).toHaveText('Not listed: the tasks on Build box, which could not be reached just now.')
  const fold = line.locator('xpath=ancestor::div[contains(@class, "cc-fold")][1]')
  await expect(fold).toHaveAttribute('data-fold', 'open')

  // Read again with every machine answering: it folds out, keeping its words while it leaves, and is gone
  await unreached([])
  await seedTask('Sidebar fold')
  await expect(fold).toHaveAttribute('data-fold', 'closing')
  await expect(line).toHaveText('Not listed: the tasks on Build box, which could not be reached just now.')
  await expect(page.getByTestId('tasks-unreached')).toHaveCount(0)
})

test('Inbox: while a question waits on the person the whole capsule is the signal and hops, the press area stays put, and it settles when none remains', async ({ page }) => {
  await setup(page)
  const button = page.getByTestId('counter')
  const capsule = page.getByTestId('counter-capsule')
  const look = () =>
    capsule.evaluate((el) => {
      const s = getComputedStyle(el)
      return { animation: s.animationName, color: s.color, fill: s.backgroundColor, edge: s.borderTopColor }
    })
  const quiet = await look()
  expect(quiet.animation).toBe('none')

  const id = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await expect(button).toHaveAttribute('data-hop', 'true')
  // The text and the icon take the edge's ink (once the colour fade has run), and the fill is a faint tint of it, not the quiet capsule's
  await expect.poll(async () => (await look()).animation).toBe('cc-hop')
  await expect.poll(async () => {
    const l = await look()
    return l.color === l.edge
  }).toBe(true)
  expect((await look()).fill).not.toBe(quiet.fill)
  // The capsule moves, the button under the pointer does not
  const still = (await button.boundingBox())!
  const tops = new Set<number>()
  await expect
    .poll(async () => {
      tops.add(Math.round((await capsule.boundingBox())!.y * 10))
      expect((await button.boundingBox())!.y).toBe(still.y)
      return tops.size
    })
    .toBeGreaterThan(1)
  // A press lands while it hops
  await button.click()
  await expect(page.getByTestId('inbox')).toBeVisible()
  await page.getByTestId(`mail-ask-choices-${id}-2`).click()
  await expect(button).not.toHaveAttribute('data-hop', 'true')
  // It finishes the hop it is in, and then stands still
  await expect.poll(async () => (await look()).animation, { timeout: 5000 }).toBe('none')
})

test('Inbox: with reduced motion a waiting question keeps the signal colours and the capsule does not move', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await setup(page)
  await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  const capsule = page.getByTestId('counter-capsule')
  await expect(page.getByTestId('counter')).toHaveAttribute('data-hop', 'true')
  await expect.poll(() => capsule.evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
  await expect.poll(() => capsule.evaluate((el) => getComputedStyle(el).color === getComputedStyle(el).borderTopColor)).toBe(true)
})

test('Inbox: the capsule finishes the hop it is in when the last answer is given, instead of dropping back at once', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await expect(page.getByTestId('counter')).toHaveAttribute('data-hop', 'true')
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-ask-choices-${id}-2`).click()
  // Sampled every frame for two turns: some frame has no waiting answer and the hop still running, and it ends still
  const seen = await page.evaluate(
    () =>
      new Promise<{ finishing: boolean; stopped: boolean }>((resolve) => {
        const el = document.querySelector('[data-testid=counter-capsule]')!
        const btn = document.querySelector('[data-testid=counter]')!
        let finishing = false
        const start = performance.now()
        const tick = () => {
          const running = getComputedStyle(el).animationName === 'cc-hop'
          if (running && !btn.hasAttribute('data-hop')) finishing = true
          if (performance.now() - start > 3400) return resolve({ finishing, stopped: !running })
          requestAnimationFrame(tick)
        }
        tick()
      }),
  )
  expect(seen).toEqual({ finishing: true, stopped: true })
})
