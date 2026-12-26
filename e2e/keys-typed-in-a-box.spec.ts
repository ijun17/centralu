import { expect, test, type Page } from '@playwright/test'
import { failTurn, newSession, setup } from './fixtures/control.js'
import { party, seed } from './fixtures/mail-lines.js'

const CWD = '/tmp/alpha'
const emit = (page: Page, event: Record<string, unknown>) => page.evaluate((e) => (window as any).__mock.emit(e), event)
const LONG = `rm -rf ${'build '.repeat(40)}`
const requested = (sessionId: string, requestId: string, command = 'rm -rf build') => ({ type: 'approval_request', sessionId, requestId, detail: { kind: 'command', command, cwd: CWD } })
const resolved = (sessionId: string, requestId: string) => ({ type: 'approval_resolved', sessionId, requestId, decision: 'deny' })
const answers = (page: Page) => page.evaluate(() => (window as any).__mock.approvalAnswers.map((a: any) => `${a.requestId}:${a.decision}`) as string[])
const answerElsewhere = (page: Page, id: string) => page.evaluate((i) => (window as any).__mock.mail.answer({ id: i, text: 'Use 9090.' }).then(() => undefined), id)
const repliesTo = (page: Page, id: string) => page.evaluate((i) => (window as any).__mock.mail.read({ id: i }).then((r: any) => r.replies.map((x: any) => x.body)) as string[], id)
const row = (page: Page, id: string) => page.getByTestId(`mail-waiting-${id}`)
const lit = (page: Page) => page.locator('[data-testid="inbox"] [data-cursor]')

async function threeSessions(page: Page) {
  await setup(page, { projects: [CWD] })
  return { a: await newSession(page, 'alpha', 'A'), b: await newSession(page, 'alpha', 'B'), front: await newSession(page, 'alpha', 'front') }
}

async function mailOverApproval(page: Page) {
  const { a, b } = await threeSessions(page)
  await emit(page, requested(a, 'ra'))
  const id = await seed(page, { from: party(b, 'B'), body: 'Which port?' })
  await page.getByTestId('counter').click()
  await row(page, id).click()
  await page.getByTestId('mail-reply').click()
  return { a, id }
}

type Frozen = 'before it is drawn' | 'before the key is heard'

const pressOnceShown = (page: Page, changes: Record<string, unknown>[], shown: { where: string; says?: string }, key: string, { opening, frozen }: { opening?: { id: string; waited: number }; frozen?: Frozen } = {}) =>
  page.evaluate(
    async ([events, { where, says }, pressed, opens, freezes]) => {
      const frame = () => new Promise((r) => requestAnimationFrame(r))
      const freeze = (when: typeof freezes) => {
        const until = when === freezes ? performance.now() + 700 : 0
        while (performance.now() < until);
      }
      for (const event of events) (window as any).__mock.emit(event)
      if (opens) {
        const store = (window as any).__store
        store.setState((s: any) => ({ sessions: { ...s.sessions, [opens.id]: { ...s.sessions[opens.id], waitingSince: Date.now() - opens.waited } } }))
        store.getState().toggleInbox(true)
      }
      while (!document.querySelector(where)?.textContent?.includes(says ?? '')) await frame()
      freeze('before it is drawn')
      await frame()
      await frame()
      const code = /^[a-z]$/.test(pressed) ? `Key${pressed.toUpperCase()}` : pressed
      const press = new KeyboardEvent('keydown', { key: pressed, code, bubbles: true, cancelable: true })
      freeze('before the key is heard')
      await frame()
      await frame()
      ;(document.activeElement ?? document.body).dispatchEvent(press)
    },
    [changes, shown, key, opening, frozen] as const,
  )

test('a mail answered elsewhere while a reply is typed stays with its words, and no key of them answers the request behind it (#3094)', async ({ page }) => {
  const { a, id } = await mailOverApproval(page)
  const box = page.getByTestId('mail-reply')
  await page.keyboard.type('Use 8080, ')
  await answerElsewhere(page, id)
  await expect(row(page, id)).toHaveCount(0)
  await page.keyboard.type('any day now')
  await expect(box).toHaveValue('Use 8080, any day now')
  await expect(box).toBeFocused()
  expect(await answers(page)).toEqual([])
  await page.keyboard.press('Enter')
  await expect(lit(page)).toContainText('rm -rf build')
  await expect(page.getByTestId('inbox-right').getByTestId('approve-allow')).toBeVisible()
  expect(await repliesTo(page, id)).toEqual(['Use 9090.', 'Use 8080, any day now'])
  expect(await answers(page)).toEqual([])
  await expect(row(page, a)).toBeVisible()
})

test('a reply box that goes away under the person takes the letters with it: they answer nothing until ↓ (#3094)', async ({ page }) => {
  const { id } = await mailOverApproval(page)
  await answerElsewhere(page, id)
  await expect(page.getByTestId('mail-reply')).toHaveCount(0)
  const allow = page.locator('[data-row-answer="allow"]')
  await expect(allow).toBeEnabled()
  await page.keyboard.type('yard n')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('inbox')).toBeVisible()
  expect(await answers(page)).toEqual([])
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('y')
  await expect.poll(() => answers(page)).toEqual(['ra:allow'])
})

test('a question answered elsewhere while its box is typed in: the letters do not answer the request beside it, and do after a click (#3094)', async ({ page }) => {
  const { front } = await threeSessions(page)
  const questions = [{ question: 'Which line?', header: 'Hero', multiSelect: false, options: [{ label: 'One', description: '' }, { label: 'Two', description: '' }] }]
  await emit(page, { type: 'question_request', sessionId: front, requestId: 'q1', questions })
  await emit(page, requested(front, 'rf'))
  await page.getByTestId('question-other').click()
  await page.keyboard.type('ma')
  await emit(page, { type: 'question_resolved', sessionId: front, requestId: 'q1' })
  await expect(page.getByTestId('question-other')).toHaveCount(0)
  await page.keyboard.type('ybe any')
  expect(await answers(page)).toEqual([])
  await page.getByTestId('approval-detail').click()
  await page.keyboard.press('y')
  await expect.poll(() => answers(page)).toEqual(['rf:allow'])
})

test('Done and a pick made here take the mail away though its box holds words, which wait in the mail (#3094)', async ({ page }) => {
  const { b } = await threeSessions(page)
  for (const press of ['mail-done-', 'mail-ask-choices-']) {
    const id = await seed(page, { from: party(b, 'B'), body: 'Which port?', choices: ['8080', '9090'] })
    if (await page.getByTestId('inbox').isHidden()) await page.getByTestId('counter').click()
    await row(page, id).click()
    await page.getByTestId(`mail-ask-choices-${id}-own`).click()
    await page.getByTestId('mail-reply').fill('Not sure')
    await page.getByTestId(press + id + (press === 'mail-done-' ? '' : '-1')).click()
    await expect(page.getByTestId('mail-reply')).toHaveCount(0)
    expect(await page.evaluate((i) => (window as any).__store.getState().replyDrafts[i].text, id)).toBe('Not sure')
  }
})

for (const { key, next, frozen } of [
  { key: 'y', next: 'a request' },
  { key: 'Enter', next: 'a request' },
  { key: 'd', next: 'a failed session' },
  { key: 'd', next: 'a failed session', frozen: 'before it is drawn' },
  { key: 'd', next: 'a failed session', frozen: 'before the key is heard' },
  { key: '2', next: 'a mail with choices' },
] as { key: string; next: string; frozen?: Frozen }[])
  test(`${key} pressed just as the Inbox’s current line is answered elsewhere does nothing to ${next} that takes its place${frozen ? `, though the window stands still ${frozen} (#3297)` : ' (#3094)'}`, async ({ page }) => {
    const { a, b, front } = await threeSessions(page)
    if (next === 'a request') await emit(page, requested(a, 'ra', LONG))
    if (next === 'a failed session') await failTurn(page, a)
    const line = next === 'a mail with choices' ? await seed(page, { from: party(a, 'A'), body: 'Which port?', choices: ['8080', '9090'] }) : a
    await emit(page, requested(b, 'rb'))
    await page.getByTestId('counter').click()
    await row(page, b).click({ position: { x: 40, y: 12 } })
    await expect(lit(page).getByTestId(`mail-waiting-${b}`)).toBeVisible()
    const untouched = async () => {
      expect(await answers(page)).toEqual([])
      await expect(row(page, line)).toBeVisible()
      expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(front)
    }
    await pressOnceShown(page, [resolved(b, 'rb')], { where: `[data-cursor] [data-testid="mail-waiting-${line}"]` }, key, { frozen })
    await untouched()
    await expect(async () => {
      await page.keyboard.press(key)
      await expect(untouched()).rejects.toThrow()
    }).toPass()
  })

test('d pressed just as a failed session starts again does nothing to the next one, though it was marked done here before the Inbox was closed (#3164)', async ({ page }) => {
  const { a, b } = await threeSessions(page)
  await failTurn(page, a)
  await failTurn(page, b)
  const onB = async () => {
    await page.getByTestId('counter').click()
    await row(page, b).click({ position: { x: 40, y: 12 } })
    await expect(lit(page).getByTestId(`mail-waiting-${b}`)).toBeVisible()
  }
  await onB()
  await page.keyboard.press('d')
  await expect(row(page, b)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('inbox')).toHaveCount(0)
  await failTurn(page, b)
  await onB()
  await pressOnceShown(page, [{ type: 'state_change', sessionId: b, state: 'working' }], { where: `[data-cursor] [data-testid="mail-waiting-${a}"]` }, 'd')
  await expect(row(page, a)).toBeVisible()
  expect(await page.evaluate(() => (window as any).__store.getState().settledHere.id)).toBe(b)
  await expect(async () => {
    await page.keyboard.press('d')
    await expect(row(page, a)).toHaveCount(0, { timeout: 200 })
  }).toPass()
})

for (const { waited, long = true, frozen } of [
  { waited: 0 },
  { waited: 60_000 },
  { waited: 0, frozen: 'before it is drawn' },
  { waited: 0, frozen: 'before the key is heard' },
  { waited: 0, long: false, frozen: 'before it is drawn' },
  { waited: 0, long: false, frozen: 'before the key is heard' },
] as { waited: number; long?: boolean; frozen?: Frozen }[])
  test(`y pressed as the Inbox opens with a ${long ? 'long' : 'short'} command that came ${waited} ms before ${waited === 0 ? `does nothing on its ${long ? 'card' : 'line'}, and answers it once it could be read` : 'answers it at once'}${frozen ? `, though the window stands still ${frozen} (#3297)` : ' (#3174)'}`, async ({ page }) => {
    const { a } = await threeSessions(page)
    const command = long ? LONG : 'rm -rf build'
    await emit(page, requested(a, 'ra', command))
    await expect(page.getByTestId('count-waiting')).toContainText('1')
    const where = long ? '[data-testid="inbox-right"] [data-testid="approval-detail"]' : `[data-testid="inbox-approval-what-${a}"]`
    await pressOnceShown(page, [], { where, says: command.trim() }, 'y', { opening: { id: a, waited }, frozen })
    if (waited > 0) return expect.poll(() => answers(page)).toEqual(['ra:allow'])
    expect(await answers(page)).toEqual([])
    await expect(long ? page.getByTestId('inbox-right').getByTestId('approve-allow') : page.getByTestId(`inbox-approve-allow-${a}`)).toBeEnabled()
    await expect(page.getByTestId(`inbox-approve-open-${a}`)).toHaveCount(long ? 1 : 0)
    await page.keyboard.press('y')
    await expect.poll(() => answers(page)).toEqual(['ra:allow'])
  })

for (const { place, frozen } of [{ place: 'session' }, { place: 'session', frozen: 'before the key is heard' }, { place: 'Inbox' }] as { place: 'session' | 'Inbox'; frozen?: Frozen }[])
  test(`y does nothing to a request that has just taken the place of one answered elsewhere, on its card in the ${place}${frozen ? `, though the window stands still ${frozen} (#3297)` : ' (#3094)'}`, async ({ page }) => {
    const { b, front } = await threeSessions(page)
    const id = place === 'Inbox' ? b : front
    await emit(page, requested(id, 'r1', LONG))
    if (place === 'Inbox') await page.getByTestId('counter').click()
    else await page.getByTestId('chat-stream').click()
    await expect(page.getByTestId('approval-detail')).toContainText(LONG.trim())
    const card = place === 'Inbox' ? '[data-testid="inbox-right"] [data-testid="approval-detail"]' : '[data-testid="approval-detail"]'
    await pressOnceShown(page, [resolved(id, 'r1'), requested(id, 'r2', `echo two && ${LONG}`)], { where: card, says: 'echo two' }, 'y', { frozen })
    expect(await answers(page)).toEqual([])
    await expect(async () => {
      await page.keyboard.press('y')
      expect(await answers(page)).toEqual(['r2:allow'])
    }).toPass()
  })
