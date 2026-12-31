import { test, expect, type Page } from '@playwright/test'
import { openFolds } from './fixtures/folds.js'
import { setup, newSession, failTurn } from './fixtures/control.js'
import { screenshots } from './fixtures/screenshots.js'

const PARSER = { address: 'session:mock/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }
const YOU = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
const BOSS = { ...PARSER, address: 'session:mock/s0', sessionId: 's0', name: 'Boss' }

const seed = (page: Page, spec: Record<string, unknown>) =>
  page.evaluate((s) => (window as unknown as { __mock: { seedMail(s: Record<string, unknown>): string } }).__mock.seedMail(s), spec)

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

const failHost = (page: Page, method: 'answer' | 'done') =>
  page.evaluate((m) => {
    const w = window as any
    const mail = w.__store.getState().platform.mail
    const real = mail[m].bind(mail)
    w.__fail = true
    mail[m] = (...a: unknown[]) => (w.__fail ? Promise.reject(new Error('the link is down')) : real(...a))
  }, method)

test('Mail: a long line about a mail stays one line in the conversation, cut with an ellipsis, the whole line in its tooltip', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'ask me')
  const line = `To the person: "${'Should the pricing table stay above the fold on small laptop screens, or move under the customer quotes so the hero stays short'}…"`
  await page.evaluate(
    ([s, text]) => (window as any).__mock.emit({ type: 'notice', sessionId: s, level: 'info', from: 'Centralu', label: 'mail', text }),
    [sid, line] as const,
  )
  await openFolds(page)
  const words = page.getByTestId('chat-stream').locator('[data-mark="mail"]').getByTestId('notice-summary')
  await expect(words).toHaveText(line)
  await expect(words).toHaveAttribute('title', line)
  const fit = await words.evaluate((el) => ({ height: el.getBoundingClientRect().height, line: parseFloat(getComputedStyle(el).lineHeight), cut: el.scrollWidth > el.clientWidth }))
  expect(fit.height).toBeLessThan(fit.line * 1.5)
  expect(fit.cut).toBe(true)
})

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
  await expect(right(page).getByTestId('mail-message')).toContainText('main or release?')
  await expect(page.getByTestId('mail-reply')).toHaveAttribute('placeholder', 'Reply')
  await expect(page.getByTestId('mail-reply')).toHaveAttribute('aria-label', 'Your reply')

  await page.getByTestId('mail-reply').fill('the release branch')
  await page.getByTestId('mail-send').click()
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await expect(page.getByTestId(`mail-waiting-${id}`)).toHaveCount(0)
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'narrow')
  await expect(page.getByTestId('inbox-empty')).toBeVisible()
})

test('Mail: a mail with choices lists them, a press answers once with its number, however often it is pressed, and locks the list (#1630)', async ({ page }) => {
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now', 'Ask me again'] })
  await page.getByTestId('counter').click()
  const choice = (n: number) => page.getByTestId(`mail-ask-choices-${id}-${n}`)

  await expect(page.getByTestId(`mail-ask-choices-${id}`)).toContainText('Waiting for your answer')
  await expect(choice(2)).toContainText('2.Switch now')
  await holdHost(page, 'answer')
  await choice(2).click()
  await expect(choice(1)).toBeDisabled()
  await choice(1).click({ force: true })
  await expect.poll(() => calls(page)).toEqual([[{ id, text: 'Switch now', choice: 2 }]])
  await expect(page.getByTestId(`mail-ask-choices-${id}-label`)).toHaveText('You chose')
  for (const n of [1, 2, 3]) await expect(choice(n)).toBeDisabled()
  await expect(choice(2)).toHaveAttribute('aria-pressed', 'true')
  await expect(choice(1)).toHaveAttribute('aria-pressed', 'false')
  await release(page)
  await expect(page.getByTestId(`mail-waiting-${id}`)).toHaveCount(0)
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
  await page.getByTestId(`mail-ask-choices-${id}-own`).click()
  await expect(box).toBeFocused()
  await box.fill('Neither: ask the owner, option ')
  await box.press('2')
  await expect(box).toHaveValue('Neither: ask the owner, option 2')
  await expect(page.getByTestId(`mail-ask-choices-${id}-label`)).toHaveText('Waiting for your answer')
  expect(await calls(page)).toEqual([])
  await page.getByTestId('mail-send').click()
  await expect.poll(() => calls(page)).toEqual([[{ id, text: 'Neither: ask the owner, option 2', choice: 0 }]])
  await release(page)
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${id}`).click()
  await expect(page.getByTestId(`mail-ask-choices-${id}-label`)).toHaveText('Answered')
  await expect(page.getByTestId(`mail-ask-choices-${id}-own-words`)).toHaveText('Neither: ask the owner, option 2')
  await expect(page.getByTestId(`mail-ask-choices-${id}-2`)).toHaveAttribute('aria-pressed', 'false')
})

test('Inbox: a mail with choices has no reply box until its own-answer row is pressed; closing the box folds it, keeps its words and gives the row the focus (#3084)', async ({ page }) => {
  await setup(page)
  const plain = await seed(page, { from: PARSER, body: 'Which port?' })
  const id = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  await page.getByTestId('counter').click()
  const own = page.getByTestId(`mail-ask-choices-${id}-own`)
  const box = right(page).getByTestId('mail-reply')
  await expect(own).toHaveText('Write my own answer')
  await expect(box).toHaveCount(0)
  await own.click()
  await expect(box).toBeFocused()
  await expect(right(page).getByTestId('reply-strip')).toContainText('Which branch?')
  await page.keyboard.type('a hotfix')
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  await expect(own).toBeFocused()
  await expect(page.getByTestId('inbox')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(box).toHaveValue('a hotfix')
  await page.getByTestId(`mail-waiting-${plain}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Which port?')
  await expect(box).toHaveValue('')
  await expect(right(page).getByTestId('reply-strip')).toHaveCount(0)
})

test('Inbox: a session’s mail shows under that session’s header: the mail, its choices, Done and the reply box, and none of its conversation', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Lexer')
  const id = await seed(page, { from: sessionParty(sid, 'Lexer'), body: 'Keep the old flag?', choices: ['Keep it', 'Remove it'] })
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('Lexer')
  await expect(right(page).getByTestId('mail-message')).toContainText('Keep the old flag?')
  await expect(right(page).getByTestId(`mail-ask-choices-${id}`)).toBeVisible()
  await expect(right(page).getByTestId(`mail-done-${id}`)).toBeVisible()
  await expect(right(page).getByTestId('chat-stream')).toHaveCount(0)
  await expect(right(page).getByTestId('msg-user')).toHaveCount(0)
  await expect(right(page).getByTestId('mail-reply')).toHaveCount(0)
  await expect(right(page).getByTestId('prompt-input')).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(page.getByTestId(`mail-ask-choices-${id}-own`)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('mail-reply')).toBeFocused()
  await page.keyboard.type('Remove it, and say why')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  await expect(page.getByTestId(`mail-waiting-${id}`)).toHaveCount(0)
})

test('Inbox: a row of a turn that failed shows only that turn’s last answer beside the list, and marks nothing read there (#2728)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Failed task')
  await newSession(page, 'alpha', 'In front')
  await page.evaluate((s) => {
    const m = (window as any).__mock
    m.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text: 'Two of three tests pass.' })
    m.emit({ type: 'error', sessionId: s, error: { code: 'internal', message: 'boom', retryable: false } })
  }, sid)
  await page.getByTestId('counter').click()
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('Failed task')
  await expect(right(page).getByTestId('last-answer')).toContainText('Two of three tests pass.')
  await expect(right(page).getByTestId('msg-user')).toHaveCount(0)
  await expect(right(page).getByTestId('prompt-input')).toHaveCount(0)
  await page.waitForTimeout(3500)
  await expect(page.getByTestId(`mail-waiting-${sid}`)).toBeVisible()
  await page.keyboard.press('d')
  await expect(page.getByTestId(`mail-waiting-${sid}`)).toHaveCount(0)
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
  await page.keyboard.press('Enter')
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('Lexer')
  await page.getByTestId('pane-back').click()
  await expect(page.getByTestId('inbox-list')).toBeVisible()
  await page.keyboard.press('Enter')
  await page.getByTestId('pane-open-session').click()
  await expect(page.getByTestId('inbox')).toBeHidden()
})

test('Inbox: an approval is answered on its card in the pane beside the list, the session left where it was', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'Cleaner')
  const front = await newSession(page, 'alpha', 'In front')
  const LONG = 'kill -TERM 40321 && rm -rf ./tmp/orphans && kill -TERM 40322 && rm -rf ./tmp/stale'
  await page.evaluate(({ s, c }) => (window as any).__mock.requestApproval(s, { kind: 'command', command: c, cwd: '/tmp/alpha' }, 'r-long'), { s: sid, c: LONG })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'wide')
  await expect(page.getByTestId(`inbox-approve-open-${sid}`)).toBeVisible()
  const card = right(page).getByTestId('approval-card')
  await expect(card).toContainText(LONG)
  await card.getByTestId('approve-allow').click()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers.map((a: { decision: string }) => a.decision))).toEqual(['allow'])
  await expect(page.getByTestId('inbox')).toBeVisible()
  expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(front)
})

test('Inbox: y and n answer the cursor’s approval on its card in the pane (#543)', async ({ page }) => {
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
  await expect(right(page).getByTestId('approve-allow')).toBeEnabled()
  const where = () =>
    page.evaluate(() => {
      const el = document.activeElement
      return { inbox: !!el?.closest('[data-testid="inbox"]'), list: !!el?.closest('[data-testid="inbox-list"]'), id: el?.getAttribute('data-testid') ?? el?.tagName ?? '' }
    })
  await page.keyboard.press('Tab')
  expect(await where()).toEqual({ inbox: true, list: false, id: 'pane-open-session' })
  const round: { inbox: boolean; list: boolean; id: string }[] = []
  for (let i = 0; i < 40 && round.at(-1)?.id !== 'pane-open-session'; i++) {
    await page.keyboard.press('Tab')
    round.push(await where())
  }
  expect(round.every((w) => w.inbox)).toBe(true)
  expect(round.map((w) => w.id)).toContain('approve-allow')
  expect(round.some((w) => w.list)).toBe(true)
  expect(round.at(-1)?.id).toBe('pane-open-session')
  await page.keyboard.press('Shift+Tab')
  expect(await where()).toMatchObject({ inbox: true, list: true })
})

test('Inbox: narrow, a number key on a mail row covers the list with that mail and sends nothing; there the key picks (#2229, B17)', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 700 })
  await setup(page)
  const id = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'narrow')
  await expect(page.getByTestId('inbox').locator('header')).not.toContainText('Choose')
  await holdHost(page, 'answer')
  await page.keyboard.press('1')
  await expect(right(page).getByTestId('mail-message')).toContainText('Which branch?')
  await expect(page.getByTestId(`mail-ask-choices-${id}-1`)).toBeVisible()
  expect(await calls(page)).toEqual([])
  await page.keyboard.press('1')
  await expect.poll(() => calls(page)).toEqual([[{ id, text: 'main', choice: 1 }]])
  await release(page)
})

test('Inbox: Done on a mail takes it off Waiting on you without a reply, and a failed Done says why', async ({ page }) => {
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
  await expect(page.getByTestId('counter')).toHaveAttribute('data-edge', 'answer')
  await page.getByTestId(`mail-ask-choices-${asked}-2`).click()
  await expect(row).toHaveCount(0)
  await expect(page.getByTestId('counter')).not.toHaveAttribute('data-edge', 'answer')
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
  await page.evaluate(async () => {
    const el = document.querySelector('[data-testid="mail-reply"]') as HTMLTextAreaElement
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
  })
  expect(await page.evaluate(() => (window as any).__count)).toBe(0)
  await expect(box).toHaveValue('안녕')
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toBeVisible()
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
  await expect(page.getByTestId('inbox')).toContainText('1-2 Choose')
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
  await expect(page.getByTestId('inbox')).not.toContainText('Done')
  await page.keyboard.press('d')
  await expect(page.getByTestId('mail-view')).toBeVisible()
  await expect(page.getByTestId('count-waiting')).toHaveText('1')
})

test('Inbox: a mail read but not answered stays listed, and each mail that waits is a row of its own (#2233)', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 800, height: 720 })
  const first = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  const second = await seed(page, { from: BOSS, body: 'Keep the old format?', choices: ['Keep it', 'Switch now'], replyTo: first })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('count-waiting')).toHaveText('2')
  expect(await page.locator('[data-testid^="mail-waiting-"]:not([data-testid*="-text-"])').first().getAttribute('data-testid')).toBe(`mail-waiting-${second}`)
  await page.getByTestId(`mail-waiting-${first}`).click()
  await page.getByTestId('pane-back').click()
  await expect(page.getByTestId(`mail-waiting-${first}`)).toBeVisible()
  await expect(page.getByTestId('count-waiting')).toHaveText('2')
  await page.getByTestId(`mail-waiting-${second}`).click()
  await page.getByTestId(`mail-ask-choices-${second}-2`).click()
  await page.getByTestId('pane-back').click()
  await expect(page.getByTestId(`mail-waiting-${second}`)).toHaveCount(0)
  await page.getByTestId(`mail-waiting-${first}`).click()
  await expect(page.getByTestId(`mail-ask-choices-${first}-1`)).toBeEnabled()
  await expect(page.getByTestId('count-waiting')).toHaveText('1')
})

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
  expect(after.inbox!.y + after.inbox!.h).toBeLessThanOrEqual(after.doc.view)
  expect(after.doc.height).toBeLessThanOrEqual(after.doc.view)
  expect(after.doc.top).toBe(0)
  expect(after.counter).toEqual(before.counter)
  const list = page.getByTestId('inbox-list')
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
})

const boxOf = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => {
  const { top, bottom, height } = el.getBoundingClientRect()
  return { top, bottom, height, view: window.innerHeight }
})

for (const [width, height, textSize] of [[1400, 1200, 1], [1400, 1200, 1.25], [1400, 800, 1], [1400, 480, 1.25], [800, 720, 1], [800, 300, 1.25]] as const) {
  test(`Inbox: with its pane open the panel is 80% of the window and at most 760px, however many rows wait, and stays inside the window, at ${width}×${height} and text size ${textSize} (#2985)`, async ({ page }) => {
    await setup(page)
    await page.setViewportSize({ width, height })
    await page.evaluate((z) => (window as any).__store.getState().setPrefs({ textSize: z }), textSize)
    const wanted = Math.min(760 * textSize, height * 0.8, height - 56 * textSize)
    const id = await seed(page, { from: PARSER, body: 'Question' })
    const openPane = async () => {
      await page.getByTestId('counter').click()
      if (width < 880 * textSize) await page.getByTestId(`mail-waiting-${id}`).click()
      await expect(page.getByTestId('mail-reply')).toBeVisible()
    }
    const measure = async () => {
      await expect.poll(async () => Math.abs((await boxOf(page, 'inbox')).height - wanted)).toBeLessThanOrEqual(1)
      const panel = await boxOf(page, 'inbox')
      expect(panel.bottom).toBeLessThanOrEqual(panel.view)
      expect((await boxOf(page, `mail-done-${id}`)).bottom).toBeLessThanOrEqual(panel.bottom)
    }
    await openPane()
    await measure()
    for (let i = 0; i < 40; i++) await seed(page, { from: PARSER, body: `Question ${i}` })
    await expect(page.getByTestId('count-waiting')).toHaveText('41')
    await measure()
  })
}

test('Inbox: with its pane open the panel keeps its height as a row leaves, and the list alone follows its rows (#2985)', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 1400, height: 900 })
  const first = await seed(page, { from: PARSER, body: 'Question 1' })
  await seed(page, { from: PARSER, body: 'Question 2' })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('mail-reply')).toBeVisible()
  const before = await boxOf(page, 'inbox')
  expect(before.height).toBeCloseTo(720, 0)
  await page.evaluate((id) => (window as any).__mock.mail.done({ id }), first)
  await expect(page.getByTestId(`mail-waiting-${first}`)).toHaveCount(0)
  expect((await boxOf(page, 'inbox')).height).toBe(before.height)
  await page.setViewportSize({ width: 800, height: 900 })
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'narrow')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox-list')).toBeVisible()
  expect((await boxOf(page, 'inbox')).height).toBeLessThan(300)
})

test('Inbox: a reply longer than its box leaves the mail above it more than half of the pane (#2985)', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 1400, height: 900 })
  await seed(page, { from: PARSER, body: Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the mail`).join('\n\n') })
  await page.getByTestId('counter').click()
  const reply = page.getByTestId('mail-reply')
  await reply.fill(Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the reply`).join('\n'))
  await expect.poll(async () => (await boxOf(page, 'mail-reply')).height).toBe(160)
  expect(await reply.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  const [body, pane] = [await boxOf(page, 'mail-message'), await boxOf(page, 'inbox-right')]
  expect(body.height).toBeGreaterThan(pane.height / 2)
  await screenshots(page, 'inbox-long-reply')
})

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
  await expect(page.getByTestId(`mail-row-${older}`).getByLabel('Unread')).toHaveCount(1)
  await page.getByTestId(`mail-row-${older}`).click()
  await expect(right(page).getByTestId('mail-message')).toContainText('Fixed it.')
  await expect(page.getByTestId(`mail-row-${older}`).getByLabel('Unread')).toHaveCount(0)
})

test('Inbox: the cursor takes the top row on open, follows it as rows arrive, and walks the cards too', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const older = await newSession(page, 'alpha', 'older task')
  await failTurn(page, older)
  const asked = await seed(page, { from: PARSER, body: 'main or release?' })
  await page.getByTestId('counter').click()
  const cursorOn = (testId: string) => expect(page.locator(`[data-cursor][data-testid="${testId}"], [data-cursor] [data-testid="${testId}"]`)).toHaveCount(1)
  await cursorOn(`mail-waiting-${asked}`)

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toBeHidden()
  const newer = await newSession(page, 'alpha', 'newer task')
  await failTurn(page, newer)
  await page.getByTestId('counter').click()
  await cursorOn(`mail-waiting-${asked}`)
  await page.keyboard.press('j')
  await cursorOn(`mail-waiting-${newer}`)
  await page.keyboard.press('j')
  await cursorOn(`mail-waiting-${older}`)
  await expect(right(page).getByTestId('pane-compact-name')).toHaveText('older task')
  await page.keyboard.press('k')
  await page.keyboard.press('k')
  await cursorOn(`mail-waiting-${asked}`)
  await expect(right(page).getByTestId('mail-message')).toContainText('main or release?')
})

test('Mail: a row of All mail and of Waiting show the dot of a session that has an error or waits on an approval, and none for one that is idle or working', async ({ page }) => {
  await setup(page)
  const working = await seed(page, { from: YOU, to: { ...PARSER, state: 'working' }, body: 'Translate the guide' })
  const idle = await seed(page, { from: YOU, to: { ...PARSER, sessionId: 's2', name: 'Styles', state: 'idle' }, body: 'Rename the tokens' })
  const asked = await seed(page, { from: { ...PARSER, sessionId: 's3', name: 'Tests', state: 'error' }, body: 'main or release?' })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId(`mail-people-${working}`)).toContainText('Parser')
  await expect(page.getByTestId(`mail-people-${idle}`)).toContainText('Styles')
  await expect(page.getByTestId(`mail-people-${idle}`).locator('[data-testid^="dot-"]')).toHaveCount(0)
  await expect(page.getByTestId(`mail-waiting-${asked}`).getByTestId('dot-error')).toBeVisible()
  await expect(page.getByTestId(`mail-people-${working}`).locator('[data-testid^="dot-"]')).toHaveCount(0)
})

test('Mail: a crowded row cuts the mail’s line, not the names', async ({ page }) => {
  await setup(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  const release = { ...PARSER, sessionId: 's5', name: 'release', state: 'waiting_approval' }
  const row = await seed(page, { from: release, needsReply: false, body: 'The Mac build is ready.' })
  await seed(page, {
    from: release,
    needsReply: false,
    replyTo: row,
    body: 'Sign the Mac build with the new certificate, then tell the release session which identity it used and where the notarized build is.',
  })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  const cut = (el: HTMLElement) => el.scrollWidth > el.clientWidth
  const name = page.getByTestId(`mail-people-${row}`).getByText('release', { exact: true })
  await expect(page.getByTestId(`mail-latest-${row}`)).toBeVisible()
  expect(await page.getByTestId(`mail-latest-${row}`).evaluate(cut)).toBe(true)
  expect(await name.evaluate(cut)).toBe(false)
})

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

test('A button inside a fold that is opening stays where it ends when focus brings it into view, so a press there lands on it (#2407)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await page.evaluate(
    (s) => (window as any).__mock.emit({ type: 'notice', sessionId: s, level: 'info', from: 'Claude Code', label: 'Notification', text: 'The build finished with two warnings.', summary: 'The build finished' }),
    sid,
  )
  const toggle = page.locator('[data-mark="notice"]').getByTestId('mark-toggle')
  await toggle.click()
  await expect(page.getByTestId('mark-folded')).toHaveAttribute('data-fold', 'open')
  await toggle.click()
  await expect(page.getByTestId('mark-folded')).toHaveCount(0)

  const during = await toggle.evaluate(async (el) => {
    ;(el as HTMLElement).click()
    const find = () => document.querySelector<HTMLElement>('[data-testid="notice-original-toggle"]')
    for (let i = 0; i < 10 && !find(); i++) await Promise.resolve()
    const button = find()
    if (!button) throw new Error('the button in the fold was not drawn')
    button.focus()
    button.scrollIntoView({ block: 'nearest' })
    const r = button.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, fold: document.querySelector('[data-testid="mark-folded"]')?.getAttribute('data-fold') }
  })
  expect(during.fold).toBe('opening')
  await expect(page.getByTestId('mark-folded')).toHaveAttribute('data-fold', 'open')
  const after = await page.getByTestId('notice-original-toggle').evaluate((b) => b.getBoundingClientRect().y + b.getBoundingClientRect().height / 2)
  expect(Math.abs(after - during.y)).toBeLessThan(1)
  await page.mouse.click(during.x, during.y)
  await expect(page.getByTestId('notice-original')).toBeVisible()
})

test('Inbox: a wait arriving above the cursor, then the cursor row done: the cursor lands on that row neighbour', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const oldest = await newSession(page, 'alpha', 'oldest task')
  await failTurn(page, oldest)
  const middle = await newSession(page, 'alpha', 'middle task')
  await failTurn(page, middle)
  const arriving = await newSession(page, 'alpha', 'arriving task')
  await page.getByTestId('counter').click()
  const cursorOn = (id: string) => expect(page.locator('[data-cursor]').getByTestId(`mail-waiting-${id}`)).toHaveCount(1)
  await cursorOn(middle)
  await failTurn(page, arriving)
  await expect(page.getByTestId(`mail-waiting-${arriving}`)).toBeVisible()
  await cursorOn(middle)
  await page.keyboard.press('d')
  await cursorOn(oldest)
})

test('Inbox: while a question waits on the person the capsule hops, the press area stays put, and it settles when none remains', async ({ page }) => {
  await setup(page)
  const button = page.getByTestId('counter')
  const capsule = page.getByTestId('counter-capsule')
  const animation = () => capsule.evaluate((el) => getComputedStyle(el).animationName)
  expect(await animation()).toBe('none')

  const id = await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await expect(button).toHaveAttribute('data-hop', 'true')
  await expect.poll(animation).toBe('cc-hop')
  const still = (await button.boundingBox())!
  const tops = new Set<number>()
  await expect
    .poll(async () => {
      tops.add(Math.round((await capsule.boundingBox())!.y * 10))
      expect((await button.boundingBox())!.y).toBe(still.y)
      return tops.size
    })
    .toBeGreaterThan(1)
  await button.click()
  await expect(page.getByTestId('inbox')).toBeVisible()
  await page.getByTestId(`mail-ask-choices-${id}-2`).click()
  await expect(button).not.toHaveAttribute('data-hop', 'true')
  await expect.poll(animation, { timeout: 5000 }).toBe('none')
})

test('Inbox: with reduced motion a waiting question still changes the capsule’s fill, and the capsule does not move', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await setup(page)
  const capsule = page.getByTestId('counter-capsule')
  const fill = () => capsule.evaluate((el) => getComputedStyle(el).backgroundColor)
  const quiet = await fill()
  await seed(page, { from: PARSER, body: 'How should I handle that?', choices: ['Keep the old format', 'Switch now'] })
  await expect(page.getByTestId('counter')).toHaveAttribute('data-hop', 'true')
  await expect.poll(() => capsule.evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
  await expect.poll(fill).not.toBe(quiet)
})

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
  await page.getByTestId(`mail-waiting-${d}`).click()
  await expect(page.getByTestId(`mail-bubble-${a}`)).toBeVisible()
  await inOrder()

  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.locator('[data-testid^="mail-row-"]')).toHaveCount(2)
  await expect(page.getByTestId(`mail-subject-${a}`)).toHaveText('Which branch?')
  await expect(page.getByTestId(`mail-people-${a}`)).toHaveText('Boss')
  await expect(page.getByTestId(`mail-latest-${a}`)).toHaveText('Release. Agree?')
  await expect(page.getByTestId(`mail-state-${a}`)).toHaveText('Waiting on you')
  await expect(page.getByTestId(`mail-subject-${other}`)).toHaveText('Unrelated note.')
  await expect(page.getByTestId(`mail-latest-${other}`)).toHaveCount(0)
  await page.getByTestId(`mail-row-${a}`).click()
  await inOrder()
  await expect(page.getByTestId(`mail-bubble-${d}`)).toHaveAttribute('data-opened', 'true')
  await expect(page.getByTestId(`mail-done-${d}`)).toBeVisible()
})

test('Mail: a row of All mail the person answered says what was asked, then their answer, though the question is on a page not loaded (#3043)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'Where should Stop stand?\n\n- In the box only\n- In both places' })
  for (let i = 0; i < 50; i++) await seed(page, { from: BOSS, body: `Note ${i}`, needsReply: false })
  await page.evaluate((id) => (window as any).__mock.mail.answer({ id, text: 'In the box only' }), asked)
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId('mail-earlier')).toBeVisible()
  await expect(page.getByTestId(`mail-subject-${asked}`)).toHaveText('Where should Stop stand?')
  await expect(page.getByTestId(`mail-people-${asked}`)).toHaveText('Parser')
  await expect(page.getByTestId(`mail-latest-${asked}`)).toHaveText('You: In the box only')
  await expect(page.getByTestId(`mail-state-${asked}`)).toHaveText('')
})

test('Mail: a row of All mail says Attachment for a mail that holds only a picture, never its path (#3043)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: '![](shot.png)' })
  await page.evaluate((id) => (window as any).__mock.mail.answer({ id, text: '@/home/me/.centralu/attachments/s1/1-a.png' }), asked)
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await expect(page.getByTestId(`mail-subject-${asked}`)).toHaveText('Attachment')
  await expect(page.getByTestId(`mail-latest-${asked}`)).toHaveText('You: Attachment')
})

test('Mail: a long chain opens on the mail asked for', async ({ page }) => {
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

test('a double-click on the bar that moves the window selects none of its words (#2872)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'ask me')
  await page.getByTestId('pane-header').getByTestId('session-name').dblclick({ position: { x: 6, y: 8 } })
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('')
})
