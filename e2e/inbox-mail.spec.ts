import { test, expect, type Page } from '@playwright/test'
import { setup, newSession } from './fixtures/control.js'

/**
 * The person's mailbox in the Inbox (design §8, docs/plans/mailbox.md §12.3 B, B17): a mail that waits on the person's reply is a row above
 * the sessions, every mail is under All mail by time, and the row or mail opened shows beside the list (narrow, over it). The host is the mock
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

/** A session of the window, its mail party, and the window wide or narrow (B17: the list with the pane beside it, or the list alone) */
const sessionParty = (sid: string, name = 'Worker') => ({ ...PARSER, address: `session:mock/${sid}`, sessionId: sid, name })
const right = (page: Page) => page.getByTestId('inbox-right')

test('Mail: a mail waiting on the person counts, is a row, shows beside the list, and takes the person’s reply as theirs', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'main or release?' })

  await expect(page.getByTestId('count-waiting')).toHaveText('1')
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'wide')
  await expect(page.getByTestId('inbox-empty')).toHaveCount(0)
  await expect(page.getByTestId(`mail-waiting-${id}`)).toContainText('Parser')
  await expect(page.getByTestId(`mail-waiting-text-${id}`)).toHaveText('main or release?')
  // The cursor's row shows on the right: a session this window does not have, so the mail alone
  await expect(right(page).getByTestId('mail-message')).toContainText('main or release?')
  await expect(page.getByTestId('mail-reply')).toHaveAttribute('placeholder', 'Reply')
  await expect(page.getByTestId('mail-reply')).toHaveAttribute('aria-label', 'Your reply')

  await page.getByTestId('mail-reply').fill('the release branch')
  await page.getByTestId('mail-send').click()
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await expect(page.getByTestId(`mail-waiting-${id}`)).toHaveCount(0)
  // Nothing waits: the list alone, saying so
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'narrow')
  await expect(page.getByTestId('inbox-empty')).toBeVisible()
})

test('Mail: a mail with choices lists them, a press answers once with its number, however often it is pressed, and locks the list (#1630)', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now', 'Ask me again'] })
  await page.getByTestId('counter').click()
  const choice = (n: number) => page.getByTestId(`mail-ask-choices-${id}-${n}`)

  await expect(page.getByTestId(`mail-ask-choices-${id}`)).toContainText('Choose one')
  await expect(choice(2)).toContainText('2.Switch now')
  await holdHost(page, 'answer')
  await choice(2).click()
  await expect(choice(1)).toBeDisabled()
  await choice(1).click({ force: true })
  expect(await calls(page)).toEqual([[id, 'Switch now', 2]])
  // Said what was chosen while the host takes it; no row takes another press, and the picked one stays lit
  await expect(page.getByTestId(`mail-ask-choices-${id}-label`)).toHaveText('You chose')
  for (const n of [1, 2, 3]) await expect(choice(n)).toBeDisabled()
  await expect(choice(2)).toHaveAttribute('aria-pressed', 'true')
  await expect(choice(1)).toHaveAttribute('aria-pressed', 'false')
  await release(page)
  await expect(page.getByTestId(`mail-waiting-${id}`)).toHaveCount(0)
  // Opened again from All mail, it says which was picked
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${id}`).click()
  await expect(page.getByTestId(`mail-ask-choices-${id}-label`)).toHaveText('You chose')
  await expect(choice(2)).toHaveAttribute('aria-pressed', 'true')
})

test('Mail: words in the reply box answer a mail with choices too, picking none of them; a number typed there is a word', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  await holdHost(page, 'answer')
  const box = page.getByTestId('mail-reply')
  await box.fill('Neither: ask the owner, option ')
  // The list's keys are off while a field has the keyboard
  await box.press('2')
  await expect(box).toHaveValue('Neither: ask the owner, option 2')
  await expect(page.getByTestId(`mail-ask-choices-${id}-label`)).toHaveText('Choose one')
  expect(await calls(page)).toEqual([])
  await page.getByTestId('mail-send').click()
  expect(await calls(page)).toEqual([[id, 'Neither: ask the owner, option 2', 0]])
  await release(page)
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${id}`).click()
  await expect(page.getByTestId(`mail-ask-choices-${id}-label`)).toHaveText('Answered')
  await expect(page.getByTestId(`mail-ask-choices-${id}-2`)).toHaveAttribute('aria-pressed', 'false')
})

// #2728: the mail a session sent shows alone under that session's header: never its conversation, the reply box the mail's
test('Inbox: a session’s mail shows under that session’s header: the mail, its choices, Done and the reply box, and none of its conversation', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: sessionParty(sid, 'Lexer'), body: 'Keep the old flag?', choices: ['Keep it', 'Remove it'] })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('Lexer')
  await expect(right(page).getByTestId('mail-message')).toContainText('Keep the old flag?')
  await expect(right(page).getByTestId(`mail-ask-choices-${id}`)).toBeVisible()
  await expect(right(page).getByTestId(`mail-done-${id}`)).toBeVisible()
  // The session's conversation and composer are not here
  await expect(right(page).getByTestId('chat-stream')).toHaveCount(0)
  await expect(right(page).getByTestId('msg-user')).toHaveCount(0)
  await expect(right(page).getByTestId('mail-reply')).toBeVisible()
  await expect(right(page).getByTestId('prompt-input')).toHaveCount(0)
  // Tab takes the keyboard to it from the list
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('mail-reply')).toBeFocused()
  await page.keyboard.type('Remove it, and say why')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await expect(page.getByTestId(`mail-waiting-${id}`)).toHaveCount(0)
})

test('Inbox: a finished turn’s row shows only that turn’s last answer beside the list, and marks nothing read there (#2728)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Finished task')
  // Another session in front, so the focus view does not read this one
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => {
    const m = (window as any).__mock
    m.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text: 'All done, the tests pass.' })
    m.emit({ type: 'turn_complete', sessionId: s })
  }, sid)
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('Finished task')
  await expect(right(page).getByTestId('last-answer')).toContainText('All done, the tests pass.')
  // Only the answer: not the person's message before it, nor the session's composer
  await expect(right(page).getByTestId('msg-user')).toHaveCount(0)
  await expect(right(page).getByTestId('prompt-input')).toHaveCount(0)
  // Read there for longer than the focus view's 3 seconds, the finished turn stays listed until Done
  await page.waitForTimeout(3500)
  await expect(page.getByTestId(`inbox-item-${sid}`)).toBeVisible()
  await page.keyboard.press('d')
  await expect(page.getByTestId(`inbox-item-${sid}`)).toHaveCount(0)
})

test('Inbox: narrow, opening a row covers the list with its pane, Back and Esc go back to the list, and Open session goes to it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.setViewportSize({ width: 800, height: 720 })
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: sessionParty(sid, 'Lexer'), body: 'Keep the old flag?' })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'narrow')
  await expect(page.getByTestId('inbox-right')).toHaveCount(0)
  await page.getByTestId(`mail-waiting-${id}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Keep the old flag?')
  await expect(page.getByTestId('inbox-list')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox-list')).toBeVisible()
  await expect(page.getByTestId('inbox')).toBeVisible()
  // ↵ opens the cursor's row the same way; the chevron goes back
  await page.keyboard.press('Enter')
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('Lexer')
  await page.getByTestId('pane-back').click()
  await expect(page.getByTestId('inbox-list')).toBeVisible()
  await page.keyboard.press('Enter')
  await page.getByTestId('pane-open-session').click()
  await expect(page.getByTestId('inbox')).toBeHidden()
})

test('Inbox: a command too long for the list’s row is answered on its card in the pane beside the list, the session left where it was', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Cleaner')
  const front = await newSession(page, 'alpha', 'In front')
  const LONG = 'kill -TERM 40321 && rm -rf ./tmp/orphans && kill -TERM 40322 && rm -rf ./tmp/stale'
  await page.evaluate(({ s, c }) => (window as any).__mock.requestApproval(s, { kind: 'command', command: c, cwd: '/tmp/alpha' }, 'r-long'), { s: sid, c: LONG })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'wide')
  // The 320px row has no room for it: Open there, and the whole card beside the list
  await expect(page.getByTestId(`inbox-approve-open-${sid}`)).toBeVisible()
  const card = right(page).getByTestId('approval-card')
  await expect(card).toContainText(LONG)
  await card.getByTestId('approve-allow').click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers.map((a: { decision: string }) => a.decision))).toEqual(['allow'])
  await expect(page.getByTestId('inbox')).toBeVisible()
  expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(front)
})

test('Inbox: y and n answer the cursor’s approval on its card in the pane when its row has no room for the buttons (FR-17, #543)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Cleaner')
  await newSession(page, 'alpha', 'In front')
  const LONG = 'kill -TERM 40321 && rm -rf ./tmp/orphans && kill -TERM 40322 && rm -rf ./tmp/stale'
  await page.evaluate(({ s, c }) => (window as any).__mock.requestApproval(s, { kind: 'command', command: c, cwd: '/tmp/alpha' }, 'r-key'), { s: sid, c: LONG })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId(`inbox-approve-open-${sid}`)).toBeVisible()
  await expect(right(page).getByTestId('approve-deny')).toBeEnabled()
  await page.keyboard.press('n')
  await expect.poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers.map((a: { decision: string }) => a.decision))).toEqual(['deny'])
})

test('Inbox: Tab goes round inside it, into the pane, through the pane and the list, and never behind it (B17)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Cleaner')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => (window as any).__mock.requestApproval(s, { kind: 'command', command: 'ls -la', cwd: '/tmp/alpha' }, 'r-tab'), sid)
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('approval-card')).toBeVisible()
  const where = () =>
    page.evaluate(() => {
      const el = document.activeElement
      return { inbox: !!el?.closest('[data-testid="inbox"]'), list: !!el?.closest('[data-testid="inbox-list"]'), id: el?.getAttribute('data-testid') ?? el?.tagName ?? '' }
    })
  // With no text box in the pane, its first control: the header's Open session
  await page.keyboard.press('Tab')
  expect(await where()).toEqual({ inbox: true, list: false, id: 'pane-open-session' })
  const round: { inbox: boolean; list: boolean; id: string }[] = []
  for (let i = 0; i < 40 && round.at(-1)?.id !== 'pane-open-session'; i++) {
    await page.keyboard.press('Tab')
    round.push(await where())
  }
  // Through the pane (its card's Allow) and the list, back to the first, and never anything behind the Inbox
  expect(round.every((w) => w.inbox)).toBe(true)
  expect(round.map((w) => w.id)).toContain('approve-allow')
  expect(round.some((w) => w.list)).toBe(true)
  expect(round.at(-1)?.id).toBe('pane-open-session')
  // Shift+Tab goes back round the other way: from the pane's first control to the list's last
  await page.keyboard.press('Shift+Tab')
  expect(await where()).toMatchObject({ inbox: true, list: true })
})

test('Inbox: narrow, a number key on a mail row covers the list with that mail and sends nothing; there the key picks (#2229, B17)', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 700 })
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'narrow')
  // The list alone shows no choice, so the header offers none
  await expect(page.getByTestId('inbox').locator('header')).not.toContainText('Choose')
  await holdHost(page, 'answer')
  // The row's key answers nothing: it shows the mail and its choices over the list
  await page.keyboard.press('1')
  await expect(right(page).getByTestId('mail-message')).toContainText('Which branch?')
  await expect(page.getByTestId(`mail-ask-choices-${id}-1`)).toBeVisible()
  expect(await calls(page)).toEqual([])
  // Covered, the key presses the choice on screen
  await page.keyboard.press('1')
  await expect.poll(() => calls(page)).toEqual([[id, 'main', 1]])
  await release(page)
})

test('Inbox: Done on a mail takes it off Waiting on you without a reply, and a failed Done says why (design §8)', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'main or release?' })
  await page.getByTestId('counter').click()
  await failHost(page, 'done')
  await page.getByTestId(`mail-done-${id}`).click()
  await expect(page.getByTestId('toast')).toContainText('Could not mark that done: the link is down')
  await expect(page.getByTestId(`mail-waiting-${id}`)).toBeVisible()
  await page.evaluate(() => ((window as any).__fail = false))
  await page.getByTestId(`mail-done-${id}`).click()
  await expect(page.getByTestId(`mail-waiting-${id}`)).toHaveCount(0)
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  // Still under All mail, with no reply and no mark
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId(`mail-state-${id}`)).toHaveText('')
})

test('Inbox: a mail waiting on the person is a row above the sessions, and a pick answers it and the row leaves (#2229)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  const row = page.getByTestId(`mail-waiting-${asked}`)
  await expect(row).toContainText('Parser')
  await expect(row).not.toContainText('Waiting on you')
  // The badge's edge is solid while the answer waits
  await expect(page.getByTestId('counter')).toHaveAttribute('data-edge', 'question')
  await page.getByTestId(`mail-ask-choices-${asked}-2`).click()
  await expect(row).toHaveCount(0)
  await expect(page.getByTestId('counter')).not.toHaveAttribute('data-edge', 'question')
})

test('Inbox: wide, a mail opened from its row and answered there leaves the pane to the cursor’s row (B17)', async ({ page }) => {
  await setup(page)
  const next = await seed(page, { from: PARSER, body: 'Which port?', choices: ['8080', '9090'] })
  const first = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'wide')
  await page.getByTestId(`mail-waiting-${first}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Which branch?')
  await page.getByTestId(`mail-ask-choices-${first}-2`).click()
  await expect(page.getByTestId(`mail-waiting-${first}`)).toHaveCount(0)
  // The cursor is on the row now at the top, and the pane is that row's, not the answered mail's
  await expect(right(page).getByTestId('mail-message')).toContainText('Which port?')
  await page.getByTestId(`mail-ask-choices-${next}-1`).click()
  await expect(page.getByTestId(`mail-waiting-${next}`)).toHaveCount(0)
})

test('Inbox: a mail without choices takes the answer in words alone, and a refused answer keeps them with the reason (#2327)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'Should it say what changed, or why?' })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId(`mail-ask-choices-${asked}`)).toHaveCount(0)
  await failHost(page, 'answer')
  const box = page.getByTestId('mail-reply')
  await box.fill('Why, in one line')
  await page.getByTestId('mail-send').click()
  await expect(page.getByTestId('toast')).toContainText('the link is down')
  await expect(box).toHaveValue('Why, in one line')
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toBeVisible()
  await page.evaluate(() => ((window as any).__fail = false))
  await page.getByTestId('mail-send').click()
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toHaveCount(0)
})

test('Inbox: the Enter that finishes a syllable in the reply box does not send the answer (#2327)', async ({ page }) => {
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
  const box = page.getByTestId('mail-reply')
  await box.fill('안녕')
  // The keystroke that commits a composition carries `isComposing`: it is the input method's (composition.spec.ts)
  await page.evaluate(async () => {
    const el = document.querySelector('[data-testid="mail-reply"]') as HTMLTextAreaElement
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
  })
  expect(await page.evaluate(() => (window as any).__count)).toBe(0)
  await expect(box).toHaveValue('안녕')
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toBeVisible()
  // The Enter after the composition sends
  await box.press('Enter')
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__count)).toBe(1)
})

test('Inbox: the number keys pick a choice of the mail on the right, the cursor’s, never the one under the pointer (#2229)', async ({ page }) => {
  await setup(page)
  const under = await seed(page, { from: PARSER, body: 'Ship it?', choices: ['Yes', 'No'] })
  const asked = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId(`mail-ask-choices-${asked}`)).toBeVisible()
  // The hint names the keys while the mail shown has choices
  await expect(page.getByTestId('inbox')).toContainText('1-2 Choose')
  // The pointer rests on the other row; the key still answers the one shown (the top, where the cursor opened)
  await page.getByTestId(`mail-waiting-${under}`).hover()
  await page.keyboard.press('2')
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toHaveCount(0)
  await expect(page.getByTestId(`mail-waiting-${under}`)).toBeVisible()
  await expect(page.getByTestId(`mail-ask-choices-${under}-1`)).toBeEnabled()
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${asked}`).click()
  await expect(page.getByTestId(`mail-ask-choices-${asked}-2`)).toHaveAttribute('aria-pressed', 'true')
})

test('Inbox: D on a mail opens it and takes nothing off: a mail is answered or set aside by its own button, not by a key (#2233)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await page.setViewportSize({ width: 800, height: 720 })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toBeVisible()
  // The hint says Done only off a mail
  await expect(page.getByTestId('inbox')).not.toContainText('Done')
  await page.keyboard.press('d')
  await expect(page.getByTestId('mail-view')).toBeVisible()
  await expect(page.getByTestId('mail-reply')).toBeVisible()
  await expect(page.getByTestId('count-waiting')).toHaveText('1')
})

test('Inbox: a mail read but not answered stays listed, and each mail that waits is a row of its own (#2233, design §8)', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 800, height: 720 })
  const first = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  const second = await seed(page, { from: BOSS, body: 'Keep the old format?', choices: ['Keep it', 'Switch now'], replyTo: first })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('count-waiting')).toHaveText('2')
  // Newest first, one row each, the reply among them
  expect(await page.locator('[data-testid^="mail-waiting-"]:not([data-testid*="-text-"])').first().getAttribute('data-testid')).toBe(`mail-waiting-${second}`)
  // Opened and left again: read, and still waiting on an answer, so still listed above the rows
  await page.getByTestId(`mail-waiting-${first}`).click()
  await page.getByTestId('pane-back').click()
  await expect(page.getByTestId(`mail-waiting-${first}`)).toBeVisible()
  await expect(page.getByTestId('count-waiting')).toHaveText('2')
  // Answering one leaves the other as it was, its choices open
  await page.getByTestId(`mail-waiting-${second}`).click()
  await page.getByTestId(`mail-ask-choices-${second}-2`).click()
  await page.getByTestId('pane-back').click()
  await expect(page.getByTestId(`mail-waiting-${second}`)).toHaveCount(0)
  await page.getByTestId(`mail-waiting-${first}`).click()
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

// 600px is a rem: it grows with the text zoom, as the rest of the screen does
test('Mail: on a tall window the panel stops at 600px, at any text zoom, and the list scrolls inside it', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 1400, height: 1200 })
  for (let i = 0; i < 40; i++) await seed(page, { from: PARSER, body: `Question ${i}` })
  for (const zoom of [1, 1.25]) {
    await page.evaluate((z) => (window as any).__store.getState().setPrefs({ textSize: z }), zoom)
    await page.getByTestId('counter').click()
    const list = page.getByTestId('inbox-list')
    await expect(list).toBeVisible()
    const height = (await page.getByTestId('inbox').boundingBox())!.height
    expect(height).toBeLessThanOrEqual(600 * zoom + 1)
    expect(height).toBeGreaterThan(600 * zoom - 2)
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('inbox')).toBeHidden()
  }
})

// #2213: with nothing waiting on the person the list says so; every mail is under All mail, folded, newest first
test('Inbox: with no mail waiting, the list says nothing waits and keeps every mail under All mail, newest first', async ({ page }) => {
  await setup(page)
  const older = await seed(page, { from: PARSER, body: 'Fixed it.', needsReply: false })
  const newer = await seed(page, { from: BOSS, body: 'Drafted the notes.', needsReply: false })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox-empty')).toContainText('Nothing waiting')
  await expect(page.getByTestId('inbox-everything-toggle')).toContainText('All mail')
  await expect(page.getByTestId('inbox-everything-toggle')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId(`mail-row-${older}`)).toHaveCount(0)
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId('inbox-everything')).toHaveAttribute('data-fold', 'open')
  const y = async (testId: string) => (await page.getByTestId(testId).boundingBox())!.y
  expect(await y(`mail-row-${newer}`)).toBeLessThan(await y(`mail-row-${older}`))
  // Unread until opened
  await expect(page.getByTestId(`mail-row-${older}`).getByLabel('Unread')).toHaveCount(1)
  // Opened, it shows beside the list
  await page.getByTestId(`mail-row-${older}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Fixed it.')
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
  // A row holds its button
  const cursorOn = (testId: string) => expect(page.locator(`[data-cursor][data-testid="${testId}"], [data-cursor] [data-testid="${testId}"]`)).toHaveCount(1)
  // A mail goes first (#2229): the cursor is on it
  await cursorOn(`mail-waiting-${asked}`)

  // A wait arrives: the cursor stays on the card
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toBeHidden()
  const newer = await newSession(page, 'alpha', 'newer task')
  await done(newer)
  await page.getByTestId('counter').click()
  await cursorOn(`mail-waiting-${asked}`)
  await page.keyboard.press('j')
  await cursorOn(`inbox-item-${newer}`)
  await page.keyboard.press('j')
  await cursorOn(`inbox-item-${older}`)
  // The pane beside the list follows the cursor
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('older task')
  await page.keyboard.press('k')
  await page.keyboard.press('k')
  await cursorOn(`mail-waiting-${asked}`)
  await expect(right(page).getByTestId('mail-message')).toContainText('main or release?')
})

// #2258 item 3 (owner 2026-11-14, option A): the other party's live state before its name, only when it says something
test('Mail: a row of All mail and of Waiting show the dot of a session that is working, has an error or waits on an approval, and none for one that is idle', async ({ page }) => {
  await setup(page)
  const working = await seed(page, { from: YOU, to: { ...PARSER, state: 'working' }, body: 'Translate the guide' })
  const idle = await seed(page, { from: YOU, to: { ...PARSER, sessionId: 's2', name: 'Styles', state: 'idle' }, body: 'Rename the tokens' })
  const asked = await seed(page, { from: { ...PARSER, sessionId: 's3', name: 'Tests', state: 'error' }, body: 'main or release?' })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId(`mail-people-${working}`).getByTestId('dot-working')).toBeVisible()
  await expect(page.getByTestId(`mail-people-${idle}`)).toContainText('Styles')
  await expect(page.getByTestId(`mail-people-${idle}`).locator('[data-testid^="dot-"]')).toHaveCount(0)
  await expect(page.getByTestId(`mail-waiting-${asked}`).getByTestId('dot-error')).toBeVisible()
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

// A line longer than the panel is cut, never a wider row: a wider one made a long command on an approval row measure as fitting (#683)
test('Mail: a line longer than the panel is cut, and the list grows no wider than the panel', async ({ page }) => {
  await setup(page)
  const LONG = 'Move the release signing, the notarization and the upload of every platform build to the new pipeline, and say which identity each used'
  const row = await seed(page, { from: PARSER, body: LONG, needsReply: false })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth
  const widerThanPanel = (testId: string) =>
    page.getByTestId(testId).evaluate((el) => el.getBoundingClientRect().width > (document.querySelector('[data-testid="inbox"]')?.clientWidth ?? 0) + 1)
  await expect(page.getByTestId(`mail-subject-${row}`)).toBeVisible()
  expect(await page.getByTestId(`mail-subject-${row}`).evaluate(cut)).toBe(true)
  expect(await widerThanPanel('inbox-list')).toBe(false)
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
  // The Inbox opens on that mail: a mail between two sessions shows under the header of the one it went to, the mail alone
  await page.getByTestId('mail-line-inbox').click()
  await expect(right(page).getByTestId('pane-header-compact')).toBeVisible()
  await expect(right(page).getByTestId('mail-message')).toContainText('The draft is ready.')
  await expect(right(page).locator('[data-mark="mail"]')).toHaveCount(0)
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
  await expect(page.getByTestId('inbox-right')).toBeVisible()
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

/**
 * A reply chain is one exchange (#2817): All mail lists it once, at its latest mail, with how many mails it holds, and opening it, from that
 * row or from the mail of it waiting on the person, shows the whole chain first to last, a mail between two sessions included.
 */
test('Mail: a reply chain is one row of All mail, and opens whole, first to last, wherever it opens', async ({ page }) => {
  await setup(page)
  const a = await seed(page, { from: PARSER, body: 'Which branch?', needsReply: false })
  const b = await seed(page, { from: YOU, to: PARSER, body: 'Ask Boss.', needsReply: false, replyTo: a })
  const c = await seed(page, { from: PARSER, to: BOSS, body: 'Boss, which branch?', needsReply: false, replyTo: b })
  const d = await seed(page, { from: BOSS, body: 'Release. Agree?', replyTo: c })
  const other = await seed(page, { from: BOSS, body: 'Unrelated note.', needsReply: false })
  await page.getByTestId('counter').click()

  const inOrder = async () => {
    for (const id of [a, b, c, d]) await expect(page.getByTestId(`mail-bubble-${id}`)).toBeVisible()
    const tops = await Promise.all([a, b, c, d].map(async (id) => (await page.getByTestId(`mail-bubble-${id}`).boundingBox())?.y ?? -1))
    expect(tops.every((y, i) => y >= 0 && (i === 0 || y > tops[i - 1]!))).toBe(true)
  }
  // From the mail waiting on the person, the pane shows the whole chain
  await page.getByTestId(`mail-waiting-${d}`).click()
  await expect(page.getByTestId(`mail-bubble-${a}`)).toBeVisible()
  await inOrder()

  await page.getByTestId('inbox-everything-toggle').click()
  // One row per chain: the chain under its first mail, the other mail on its own
  await expect(page.locator('[data-testid^="mail-row-"]')).toHaveCount(2)
  await expect(page.getByTestId(`mail-chain-size-${a}`)).toHaveText('· 4')
  await expect(page.getByTestId(`mail-subject-${a}`)).toHaveText('Release. Agree?')
  await expect(page.getByTestId(`mail-state-${a}`)).toHaveText('Waiting on you')
  await expect(page.getByTestId(`mail-chain-size-${other}`)).toHaveCount(0)
  await page.getByTestId(`mail-row-${a}`).click()
  await inOrder()
  // It opened on the mail waiting on the person: that one is marked, and its Done is there
  await expect(page.getByTestId(`mail-bubble-${d}`)).toHaveAttribute('data-opened', 'true')
  await expect(page.getByTestId(`mail-done-${d}`)).toBeVisible()
})

/**
 * A chain longer than the pane opens on the mail asked for (owner, 2026-12-12, #2834): it is in view with its header line in ink, the
 * first mail above it scrolled out, and nothing marks it but that line.
 */
test('Mail: a long chain opens on the mail asked for, its header in ink', async ({ page }) => {
  await setup(page)
  const long = (what: string) => Array.from({ length: 14 }, (_, i) => `${what}, line ${i + 1}.`).join('\n\n')
  const a = await seed(page, { from: PARSER, body: long('The plan'), needsReply: false })
  const b = await seed(page, { from: YOU, to: PARSER, body: long('My notes'), needsReply: false, replyTo: a })
  const c = await seed(page, { from: PARSER, body: 'Release it now?', replyTo: b })
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${c}`).click()

  await expect(page.getByTestId(`mail-bubble-${a}`)).toBeAttached()
  await expect(page.getByTestId(`mail-head-${c}`)).toBeInViewport()
  await expect(page.getByTestId(`mail-head-${a}`)).not.toBeInViewport()
  const ink = async (id: string) => page.getByTestId(`mail-head-${id}`).evaluate((el) => getComputedStyle(el).color)
  expect(await ink(c)).not.toBe(await ink(a))
  await expect(page.getByTestId(`mail-bubble-${c}`)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
})

test('Mail: an opened mail’s words can be dragged over and copied, though the Inbox hangs from the bar that moves the window (#2856)', async ({ page }) => {
  await setup(page)
  const a = await seed(page, { from: PARSER, body: 'Which branch should the release take today?', needsReply: false })
  const b = await seed(page, { from: PARSER, body: 'Release it from main now?', replyTo: a })
  await page.getByTestId('counter').click()
  await page.getByTestId(`mail-waiting-${b}`).click()
  const words = page.getByTestId(`mail-bubble-${a}`).getByTestId('markdown')
  await expect(words).toBeVisible()

  const box = (await words.boundingBox())!
  await page.mouse.move(box.x + 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain('branch should the release')
  await expect(page.getByTestId('inbox')).toBeVisible()
})
