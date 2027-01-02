import { expect, test, type Page } from '@playwright/test'
import { QUESTIONS, emitEvent, newSession, nextFrames, setup } from './fixtures/control.js'
import { answerTo, bubble, mailLine, party, seed, twoSessions } from './fixtures/mail-lines.js'
import { openGrid } from './fixtures/panel.js'

const box = (page: Page) => page.getByTestId('prompt-input')
const stop = (page: Page) => page.getByTestId('turn-stop')
const send = (page: Page) => page.getByTestId('send')
const stops = (page: Page) => page.evaluate(() => (window as any).__mock.interrupts.length as number)
const sent = (page: Page, sid: string) => page.evaluate((s) => ((window as any).__store.getState().chat[s] ?? []).filter((i: any) => i.kind === 'user').map((i: any) => i.text as string), sid)
const draft = (page: Page, sid: string, text: string) => page.evaluate(([s, t]) => (window as any).__store.getState().setDraft(s, { text: t, attachments: [] }), [sid, text] as const)
const working = (page: Page) => emitEvent(page, 0, { type: 'state_change', state: 'working' })

async function pointAt(page: Page, testId: string): Promise<void> {
  const at = (await page.getByTestId(testId).boundingBox())!
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
}
async function press(page: Page): Promise<void> {
  await page.mouse.down()
  await page.mouse.up()
}

async function idleSession(page: Page): Promise<string> {
  await page.clock.install()
  await setup(page, { projects: ['/tmp/alpha'] })
  return newSession(page, 'alpha')
}

const attach = (page: Page) => page.getByTestId('attach-input').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') })

test('While the session works the button is Stop whatever the box holds, in the place of Send (#3602)', async ({ page }) => {
  await idleSession(page)
  await expect(send(page)).toBeDisabled()
  const [place, text] = [await send(page).boundingBox(), await box(page).boundingBox()]
  await working(page)
  await expect(stop(page)).toBeVisible()
  await expect(send(page)).toHaveCount(0)
  expect(await stop(page).boundingBox()).toEqual(place)
  expect(await box(page).boundingBox()).toEqual(text)
  await box(page).fill('one more thing')
  await expect(stop(page)).toBeVisible()
  await expect(send(page)).toHaveCount(0)
  await attach(page)
  await expect(page.getByTestId('attachment-list')).toContainText('notes.txt')
  await expect(stop(page)).toBeVisible()
  await expect(send(page)).toHaveCount(0)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(send(page)).toBeEnabled()
  await expect(stop(page)).toHaveCount(0)
})

test('A reply to a mail has the same Stop while the session works, and Enter in the text sends the reply (#3602)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?' })
  await mailLine(page, sid, [ask], true)
  await bubble(page, ask).getByRole('button', { name: 'Reply', exact: true }).click()
  await page.getByTestId('mail-reply').fill('main')
  await expect(stop(page)).toBeVisible()
  await expect(page.getByTestId('mail-send')).toHaveCount(0)
  await page.getByTestId('mail-reply').press('Enter')
  await expect.poll(async () => (await answerTo(page, ask))?.body).toBe('main')
  await expect(box(page)).toBeFocused()
  expect(await stops(page)).toBe(0)
})

test('The second click of a double click on Send does not stop the turn, and a later click does (#3033)', async ({ page }) => {
  const sid = await idleSession(page)
  await box(page).fill('go on')
  await pointAt(page, 'send')
  await press(page)
  await expect(stop(page)).toBeVisible()
  await press(page)
  expect(await sent(page, sid)).toEqual(['go on'])
  expect(await stops(page)).toBe(0)
  await page.clock.runFor(600)
  await press(page)
  await expect.poll(() => stops(page)).toBe(1)
})

test('Stop leaves what is written in the box, and the second click of a double click on it does not send that (#3602)', async ({ page }) => {
  const sid = await idleSession(page)
  await working(page)
  await box(page).fill('half a thought')
  await page.clock.runFor(600)
  await pointAt(page, 'turn-stop')
  await press(page)
  await expect(send(page)).toBeEnabled()
  await press(page)
  expect(await stops(page)).toBe(1)
  expect(await sent(page, sid)).toEqual([])
  await expect(box(page)).toHaveValue('half a thought')
  await page.clock.runFor(600)
  await press(page)
  await expect.poll(() => sent(page, sid)).toEqual(['half a thought'])
})

for (const { to, frozen } of [
  { to: 'Stop', frozen: 'before it is drawn' },
  { to: 'Send', frozen: 'before it is drawn' },
  { to: 'Stop', frozen: 'before the press is heard' },
])
  test(`A press just as ${to} takes its place does nothing, though the window stands still ${frozen} (#3297)`, async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    const sid = await newSession(page, 'alpha')
    if (to === 'Send') await working(page)
    await draft(page, sid, 'go on')
    const [before, after] = to === 'Send' ? [stop(page), send(page)] : [send(page), stop(page)]
    await expect(before).toBeEnabled()
    await page.evaluate(
      async ([event, shown, freezes]) => {
        const frame = () => new Promise((r) => requestAnimationFrame(r))
        const freeze = (when: string) => {
          const until = when === freezes ? performance.now() + 700 : 0
          while (performance.now() < until);
        }
        ;(window as any).__mock.emit(event)
        while (!document.querySelector(`[data-testid="${shown}"]`)) await frame()
        const place = document.querySelector(`[data-testid="${shown}"]`)!
        freeze('before it is drawn')
        await frame()
        await frame()
        const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        freeze('before the press is heard')
        place.dispatchEvent(down)
        place.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
      },
      [
        { sessionId: sid, ...(to === 'Send' ? { type: 'turn_complete' } : { type: 'state_change', state: 'working' }) },
        to === 'Send' ? 'send' : 'turn-stop',
        frozen,
      ] as const,
    )
    const done = async () => (await sent(page, sid)).length + (await stops(page))
    expect(await done()).toBe(0)
    await expect(async () => {
      await after.click({ timeout: 1000 })
      expect(await done()).toBe(1)
    }).toPass()
  })

test('The first press after a drag and drop, which WebKit on macOS sends without its pointerdown, stops the turn', async ({ page }) => {
  await idleSession(page)
  await box(page).fill('go on')
  await pointAt(page, 'send')
  await press(page)
  await expect(stop(page)).toBeVisible()
  await page.clock.runFor(600)
  await page.evaluate(() => window.addEventListener('pointerdown', (e) => e.stopImmediatePropagation(), true))
  await press(page)
  await expect.poll(() => stops(page)).toBe(1)
})

test('A press that goes down on Send and up on Stop does neither (#3033)', async ({ page }) => {
  const sid = await idleSession(page)
  await draft(page, sid, 'go on')
  await pointAt(page, 'send')
  await page.mouse.down()
  await working(page)
  await expect(stop(page)).toBeVisible()
  await page.clock.runFor(600)
  await page.mouse.up()
  expect(await stops(page)).toBe(0)
  expect(await sent(page, sid)).toEqual([])
})

test('With the keyboard: Enter in the text sends and never stops, Stop is reached by Tab, and the caret returns to the text (#3033)', async ({ page }) => {
  const sid = await idleSession(page)
  await box(page).fill('go on')
  await send(page).focus()
  await page.keyboard.press('Enter')
  await expect(stop(page)).toBeVisible()
  await expect(box(page)).toBeFocused()
  await page.keyboard.press('Enter')
  expect(await stops(page)).toBe(0)
  await page.keyboard.type('and this')
  await page.keyboard.press('Enter')
  await expect.poll(() => sent(page, sid)).toEqual(['go on', 'and this'])
  await page.keyboard.type('half a thought')
  await expect(async () => {
    await page.keyboard.press('Tab')
    await expect(stop(page)).toBeFocused({ timeout: 100 })
  }).toPass()
  await page.keyboard.down('Enter')
  await expect.poll(() => stops(page)).toBe(1)
  await expect(box(page)).toBeFocused()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(box(page)).toHaveValue('half a thought')
  expect(await sent(page, sid)).toEqual(['go on', 'and this'])
})

test('Send gives the keyboard to the text also while the answer it gave is on its way and no turn runs (#3602)', async ({ page }) => {
  await idleSession(page)
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })
  await page.evaluate(() => void ((window as any).__mock.agents.answerQuestion = () => new Promise(() => {})))
  await box(page).fill('Kimbap')
  await send(page).focus()
  await page.keyboard.press('Enter')
  await expect(send(page)).toBeDisabled()
  await expect(box(page)).toBeFocused()
})

test('In a grid panel too short for its message box, Tab reaches Stop and brings the box up (#3033)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  const { other, sid } = await twoSessions(page)
  await openGrid(page, [other, sid])
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'state_change', sessionId: s, state: 'working' }), sid)
  const shell = page.getByTestId(`grid-panel-${sid}`).getByTestId('composer-shell')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(shell).not.toHaveAttribute('data-up', 'true')
  await shell.getByTestId('turn-stop').focus()
  await expect(shell).toHaveAttribute('data-up', 'true')
  await shell.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => null))))
  await expect(async () => {
    const [tip, button] = [await page.getByRole('tooltip').boundingBox(), await shell.getByTestId('turn-stop').boundingBox()]
    expect(tip!.y + tip!.height).toBeLessThanOrEqual(button!.y)
  }).toPass({ timeout: 5000 })
  await page.keyboard.press('Enter')
  await expect.poll(() => stops(page)).toBe(1)
})

test('In a grid panel too short for its message box, a click on Stop lets the box go down again (#3033)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 })
  const { other, sid } = await twoSessions(page)
  await openGrid(page, [other, sid])
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'state_change', sessionId: s, state: 'working' }), sid)
  const shell = page.getByTestId(`grid-panel-${sid}`).getByTestId('composer-shell')
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await expect(shell).not.toHaveAttribute('data-up', 'true')
  const panel = (await page.getByTestId(`grid-panel-${sid}`).boundingBox())!
  await page.mouse.move(panel.x + panel.width / 2, panel.y + panel.height - 10, { steps: 3 })
  await expect(shell).toHaveAttribute('data-up', 'true')
  await expect(async () => {
    await shell.getByTestId('turn-stop').click({ timeout: 1000 })
    expect(await stops(page)).toBe(1)
  }).toPass()
  await expect(shell.getByTestId('send')).toBeDisabled()
  await page.mouse.move(panel.x + panel.width / 2, panel.y + 5, { steps: 40 })
  await expect(shell).not.toHaveAttribute('data-up', 'true')
})

test('Stop is busy until the turn ends, and one the tool did not confirm is read out in the place of the state (#3033)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await idleSession(page)
  await working(page)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'b1', summary: { tool: 'Bash', title: 'npm test', paths: [] } })
  await page.evaluate(() => {
    const { agents, interrupts } = (window as any).__mock
    agents.interrupt = async ({ sessionId }: { sessionId: string }) => void interrupts.push(sessionId)
  })
  await stop(page).focus()
  await page.keyboard.press('Enter')
  await expect(stop(page)).toHaveAccessibleName('Stopping…')
  await expect(stop(page)).toBeFocused()
  await page.keyboard.press('Enter')
  expect(await stops(page)).toBe(1)

  const text = 'Claude Code has not confirmed the stop after 10 s. The turn is still running.'
  await emitEvent(page, 0, { type: 'notice', level: 'warning', text, from: 'Centralu', label: 'stop not confirmed' })
  const said = page.getByRole('status').filter({ hasText: text })
  await expect(said).toBeInViewport({ ratio: 1 })
  expect(await said.evaluate((el) => el.closest('button') === null && el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(page.getByTestId('turn-label')).toHaveCount(0)
  await expect(stop(page)).toHaveAccessibleName('Stop the turn')
  const line = await said.elementHandle()
  await emitEvent(page, 0, { type: 'tool_call', callId: 'b2', summary: { tool: 'Read', title: 'a.ts', paths: [] } })
  await expect(page.getByTestId('fold-line')).toHaveCount(2)
  await expect(said).toBeInViewport({ ratio: 1 })
  expect(await line.evaluate((el) => el.isConnected)).toBe(true)
})

test('The line of the working run stays under the pointer as it opens and folds, with the plan above it (#3033)', async ({ page }) => {
  await idleSession(page)
  await working(page)
  for (let i = 0; i < 12; i++) await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: `Paragraph ${i}.\n\n` })
  await emitEvent(page, 0, { type: 'tool_call', callId: 'a', summary: { tool: 'Read', title: 'parser.ts', paths: [] } })
  await emitEvent(page, 0, { type: 'plan_update', steps: ['Read the parser', 'Split it', 'Run the tests'].map((text) => ({ text, status: 'pending' })) })
  const line = page.getByTestId('fold-line').last()
  await expect(page.getByTestId('turn-plan')).toBeVisible()
  await nextFrames(page, 20)
  const before = (await line.boundingBox())!
  await pointAt(page, 'fold-line')
  await press(page)
  await expect(line).toHaveAttribute('data-fold-open', 'true')
  await expect(page.getByTestId('tool-card')).toBeVisible()
  await nextFrames(page, 20)
  expect((await line.boundingBox())!.y).toBeCloseTo(before.y, 0)
  await expect(page.getByTestId('turn-plan')).toHaveCount(1)
  await press(page)
  await expect(line).toHaveAttribute('data-fold-open', 'false')
  await expect(page.getByTestId('tool-card')).toHaveCount(0)
  expect((await line.boundingBox())!.y).toBeCloseTo(before.y, 0)
})

test('A reader further up keeps their place while text arrives above the state and a plan (#3033)', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha')
  await working(page)
  const text = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `Line ${from + i} of the answer\n\n`).join('')
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: text(0, 30) })
  await emitEvent(page, 0, { type: 'plan_update', steps: Array.from({ length: 6 }, (_, i) => ({ text: `Step ${i}`, status: 'pending' })) })
  await expect(page.getByTestId('turn-state')).toBeInViewport()
  await nextFrames(page, 30)
  await page.getByTestId('chat-stream').hover()
  await page.mouse.wheel(0, -200)
  const line = page.getByText('Line 26 of the answer', { exact: true })
  const top = () => line.evaluate((el) => el.getBoundingClientRect().top)
  await expect(page.getByTestId('turn-state')).not.toBeInViewport()
  await nextFrames(page, 10)
  const at = await top()
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: text(30, 34) })
  await expect(page.getByText('Line 33 of the answer', { exact: true })).toBeAttached()
  await nextFrames(page, 10)
  expect(Math.abs((await top()) - at)).toBeLessThanOrEqual(1)
})

test('A reply sent with the mouse puts the caret in the message box, wherever it was (#3033)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  await page.evaluate((s) => (window as any).__mock.emit({ type: 'turn_complete', sessionId: s }), sid)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?' })
  await mailLine(page, sid, [ask], true)
  await bubble(page, ask).getByRole('button', { name: 'Reply', exact: true }).click()
  await page.getByTestId('mail-reply').fill('main')
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await expect(async () => {
    await page.getByTestId('mail-send').click({ timeout: 1000 })
    await expect(box(page)).toBeFocused({ timeout: 500 })
  }).toPass()
  expect((await answerTo(page, ask)).body).toBe('main')
})

test("The state stands once, at the end of the conversation: on the run's line while it is folded, on a line of its own otherwise (#3033)", async ({ page }) => {
  await idleSession(page)
  await working(page)
  const [label, fold] = [page.getByTestId('turn-label'), page.getByTestId('fold-line')]
  await expect(label).toHaveText('Waiting for response')
  await expect(fold).toHaveCount(0)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'b1', summary: { tool: 'Bash', title: 'npm test', paths: [] } })
  await expect(label).toHaveText('Bash')
  const line = page.locator('[data-index]').filter({ has: fold })
  await expect(line.getByTestId('turn-label')).toHaveCount(1)
  await page.clock.runFor(20_000)
  await expect(line).toContainText(/20s/)
  await emitEvent(page, 0, { type: 'tool_call', callId: 'b2', summary: { tool: 'Read', title: 'a.ts', paths: [] } })
  await emitEvent(page, 0, { type: 'tool_result', callId: 'b2', ok: true, summary: '' })
  await expect(page.getByTestId('fold-summary')).toHaveText('2 tools')
  await expect(label).toHaveText('Bash')

  await fold.click()
  await page.clock.runFor(300)
  await expect(label).toHaveText('Bash')
  await expect(line.getByTestId('turn-label')).toHaveCount(0)
  await expect(page.getByTestId('fold-summary')).toHaveText('2 tools')
  await fold.click()
  await page.clock.runFor(300)
  await expect(line.getByTestId('turn-label')).toHaveCount(1)

  await emitEvent(page, 0, { type: 'tool_result', callId: 'b1', ok: true, summary: '' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'All pass.' })
  await expect(label).toHaveText('Waiting for response')
  await expect(line.getByTestId('turn-label')).toHaveCount(0)
})
