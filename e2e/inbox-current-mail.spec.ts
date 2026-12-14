import { test, expect, type Page } from '@playwright/test'
import { setup, newSession } from './fixtures/control.js'

const PARSER = { address: 'session:mock/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }

const seed = (page: Page, spec: Record<string, unknown>) =>
  page.evaluate((s) => (window as unknown as { __mock: { seedMail(s: Record<string, unknown>): string } }).__mock.seedMail(s), spec)

const right = (page: Page) => page.getByTestId('inbox-right')

const watchPairing = (page: Page) =>
  page.evaluate(() => {
    const w = window as any
    w.__drift = []
    const idOf = (el: Element | null | undefined, prefix: string) => el?.getAttribute('data-testid')?.slice(prefix.length) ?? null
    const look = () => {
      const inbox = document.querySelector('[data-testid="inbox"]')
      if (!inbox) return
      const lit = inbox.querySelector('[data-cursor] [data-testid^="mail-waiting-"]')
      const litSession = inbox.querySelector('[data-cursor] [data-testid^="inbox-item-"]')
      const pane = inbox.querySelector('[data-testid="inbox-right"]')
      const bubbles = pane ? [...pane.querySelectorAll('[data-testid^="mail-bubble-"]')] : []
      const shown = idOf(bubbles.find((b) => b.hasAttribute('data-opened')) ?? (bubbles.length === 1 ? bubbles[0] : null), 'mail-bubble-')
      const highlighted = idOf(lit, 'mail-waiting-')
      const listed = shown !== null && inbox.querySelector(`[data-testid="mail-waiting-${CSS.escape(shown)}"]:not([inert] *)`) !== null
      const apart = highlighted !== null ? highlighted !== shown : shown !== null && (listed || litSession !== null)
      if (apart) w.__drift.push({ highlighted, shown, session: idOf(litSession, 'inbox-item-') })
    }
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-cursor', 'data-opened', 'inert'] })
  })
const drift = (page: Page) => page.evaluate(() => (window as any).__drift as unknown[])
const lit = (page: Page) => page.locator('[data-testid="inbox"] [data-cursor]')

const holdRead = (page: Page, id: string) =>
  page.evaluate((held) => {
    const w = window as any
    const mail = w.__store.getState().platform.mail
    const real = mail.read.bind(mail)
    w.__release = () => {}
    w.__answered = false
    mail.read = (asked: string) =>
      asked === held ? new Promise((resolve) => (w.__release = () => resolve(real(asked).finally(() => (w.__answered = true))))) : real(asked)
  }, id)

test('Inbox: wide, the mail shown leaving the list, answered or done, hands the highlight and the pane to the same next mail (#2886)', async ({ page }) => {
  await setup(page)
  const last = await seed(page, { from: PARSER, body: 'Which host?', choices: ['a', 'b'] })
  const next = await seed(page, { from: PARSER, body: 'Which port?', choices: ['8080', '9090'] })
  const top = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'wide')
  await watchPairing(page)
  await page.getByTestId(`mail-waiting-${next}`).click()
  await expect(right(page).getByTestId(`mail-bubble-${next}`)).toBeVisible()
  await page.getByTestId(`mail-ask-choices-${next}-2`).click()
  await expect(page.getByTestId(`mail-waiting-${next}`)).toHaveCount(0)
  await expect(lit(page).getByTestId(`mail-waiting-${last}`)).toBeVisible()
  await expect(right(page).getByTestId(`mail-bubble-${last}`)).toBeVisible()
  await page.getByTestId(`mail-done-${last}`).click()
  await expect(page.getByTestId(`mail-waiting-${last}`)).toHaveCount(0)
  await expect(lit(page).getByTestId(`mail-waiting-${top}`)).toBeVisible()
  await expect(right(page).getByTestId(`mail-bubble-${top}`)).toBeVisible()
  expect(await drift(page)).toEqual([])
})

test('Inbox: wide, a mail opened from All mail takes the highlight to its row, or off the list when it waits on nothing, and keeps it there as it leaves (#2886)', async ({ page }) => {
  await setup(page)
  const read = await seed(page, { from: PARSER, body: 'FYI: the build is green.', needsReply: false })
  const asked = await seed(page, { from: PARSER, body: 'Which port?', choices: ['8080', '9090'] })
  const top = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'wide')
  await expect(lit(page).getByTestId(`mail-waiting-${top}`)).toBeVisible()
  await watchPairing(page)
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${asked}`).click()
  await expect(right(page).getByTestId(`mail-bubble-${asked}`)).toBeVisible()
  await expect(lit(page).getByTestId(`mail-waiting-${asked}`)).toBeVisible()
  await page.getByTestId(`mail-ask-choices-${asked}-1`).click()
  await expect(page.getByTestId(`mail-waiting-${asked}`)).toHaveCount(0)
  await expect(right(page).getByTestId('mail-message')).toBeVisible()
  await page.getByTestId(`mail-row-${read}`).click()
  await expect(right(page).getByTestId(`mail-bubble-${read}`)).toBeVisible()
  await expect(lit(page)).toHaveCount(0)
  await page.keyboard.press('ArrowDown')
  await expect(lit(page).getByTestId(`mail-waiting-${top}`)).toBeVisible()
  await expect(right(page).getByTestId(`mail-bubble-${top}`)).toBeVisible()
  expect(await drift(page)).toEqual([])
})

test('Inbox: Open in Inbox from a conversation shows that mail, highlighted, though another mail waits on top and its read is slow (#2886)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  const asked = await seed(page, { from: { ...PARSER, address: `session:mock/${sid}`, sessionId: sid, name: 'Worker' }, body: 'Ship the theme fix?', choices: ['Yes', 'No'] })
  await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  await page.evaluate(
    ([s, m]) => (window as any).__mock.emit({ type: 'notice', sessionId: s, level: 'info', from: 'Centralu', label: 'mail', text: '1 message from a session of your project', mail: [{ messageId: m }] }),
    [sid, asked] as const,
  )
  await page.locator('[data-mark="mail"]').getByTestId('mark-toggle').click()
  await expect(page.getByTestId('mail-line-message')).toContainText('Ship the theme fix?')
  await holdRead(page, asked)
  await watchPairing(page)
  await page.getByTestId('mail-line-inbox').click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'wide')
  await expect(right(page).getByTestId(`mail-bubble-${asked}`)).toBeVisible()
  await expect(lit(page).getByTestId(`mail-waiting-${asked}`)).toBeVisible()
  await page.evaluate(() => (window as any).__release())
  await expect.poll(() => page.evaluate(() => (window as any).__answered as boolean)).toBe(true)
  await expect(right(page).getByTestId(`mail-bubble-${asked}`)).toBeVisible()
  await expect(lit(page).getByTestId(`mail-waiting-${asked}`)).toBeVisible()
  expect(await drift(page)).toEqual([])
})

test('Inbox: a read that keeps failing with the cursor on its mail is asked once, and the mail stays shown with why (#2886)', async ({ page }) => {
  await setup(page)
  const asked = await seed(page, { from: PARSER, body: 'Which branch?', choices: ['main', 'release'] })
  await page.evaluate(() => {
    const w = window as any
    w.__reads = 0
    w.__mock.mail.read = () => ((w.__reads += 1), Promise.reject(new Error('link down')))
  })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('toast')).toContainText('Could not open this mail')
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  expect(await page.evaluate(() => (window as any).__reads as number)).toBe(1)
  await expect(right(page).getByTestId(`mail-bubble-${asked}`)).toBeVisible()
  await expect(lit(page).getByTestId(`mail-waiting-${asked}`)).toBeVisible()
})

test('Inbox: wide, with nothing waiting, ↑ and ↓ keep the mail opened from All mail (#2886)', async ({ page }) => {
  await setup(page)
  const read = await seed(page, { from: PARSER, body: 'FYI: the build is green.', needsReply: false })
  await page.getByTestId('counter').click()
  await page.getByTestId('inbox-everything-toggle').click()
  await page.getByTestId(`mail-row-${read}`).click()
  await expect(page.getByTestId('inbox')).toHaveAttribute('data-layout', 'wide')
  await expect(right(page).getByTestId(`mail-bubble-${read}`)).toBeVisible()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowDown')
  await expect(right(page).getByTestId(`mail-bubble-${read}`)).toBeVisible()
  await expect(lit(page)).toHaveCount(0)
})
