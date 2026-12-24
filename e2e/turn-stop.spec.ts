import { expect, test, type Page } from '@playwright/test'
import { emitEvent, newSession, setup } from './fixtures/control.js'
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

test('While the session works the button is Stop when the box is empty and Send when it holds words, in one place (#3033)', async ({ page }) => {
  await idleSession(page)
  await expect(send(page)).toBeDisabled()
  const [place, text] = [await send(page).boundingBox(), await box(page).boundingBox()]
  await working(page)
  await expect(stop(page)).toBeVisible()
  await expect(send(page)).toHaveCount(0)
  expect(await stop(page).boundingBox()).toEqual(place)
  expect(await box(page).boundingBox()).toEqual(text)
  await box(page).fill('one more thing')
  await expect(send(page)).toBeEnabled()
  await expect(stop(page)).toHaveCount(0)
  await box(page).fill(' ')
  await expect(stop(page)).toBeVisible()
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(send(page)).toBeDisabled()
})

test('The second click of a double click on Send does not stop the turn, and a later click does (#3033)', async ({ page }) => {
  const sid = await idleSession(page)
  await working(page)
  await box(page).fill('go on')
  await page.clock.runFor(600)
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

test('A press meant for Stop does not send words that just came into the box, and Enter in the text sends at once (#3033)', async ({ page }) => {
  const sid = await idleSession(page)
  await working(page)
  await expect(stop(page)).toBeVisible()
  await page.clock.runFor(600)
  await pointAt(page, 'turn-stop')
  await draft(page, sid, 'came back')
  await expect(send(page)).toBeEnabled()
  await press(page)
  expect(await sent(page, sid)).toEqual([])
  await expect(box(page)).toHaveValue('came back')
  await box(page).press('Enter')
  await expect.poll(() => sent(page, sid)).toEqual(['came back'])
})

test('A press that goes down on Send and up on Stop does neither (#3033)', async ({ page }) => {
  const sid = await idleSession(page)
  await working(page)
  await draft(page, sid, 'go on')
  await page.clock.runFor(600)
  await pointAt(page, 'send')
  await page.mouse.down()
  await draft(page, sid, '')
  await expect(stop(page)).toBeVisible()
  await page.clock.runFor(600)
  await page.mouse.up()
  expect(await stops(page)).toBe(0)
  expect(await sent(page, sid)).toEqual([])
})

test("The second click of a double click on a reply's Send does not send the session's own unsent message (#3033)", async ({ page }) => {
  await page.clock.install()
  const { sid } = await twoSessions(page)
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch?' })
  await mailLine(page, sid, [ask], true)
  await draft(page, sid, 'not sent yet')
  const before = await sent(page, sid)
  await bubble(page, ask).getByRole('button', { name: 'Reply', exact: true }).click()
  await page.getByTestId('mail-reply').fill('main')
  await page.clock.runFor(600)
  await pointAt(page, 'mail-send')
  await press(page)
  await expect(box(page)).toHaveValue('not sent yet')
  await expect(box(page)).toBeFocused()
  await press(page)
  expect((await answerTo(page, ask)).body).toBe('main')
  expect(await sent(page, sid)).toEqual(before)
  await expect(box(page)).toHaveValue('not sent yet')
})

test('With the keyboard: Enter in an empty box never stops, Stop is a Tab away, and the caret returns to the text (#3033)', async ({ page }) => {
  await idleSession(page)
  await working(page)
  await expect(stop(page)).toBeVisible()
  await box(page).press('Enter')
  expect(await stops(page)).toBe(0)
  await box(page).fill('go on')
  await send(page).focus()
  await page.keyboard.press('Enter')
  await expect(stop(page)).toBeVisible()
  await expect(box(page)).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(stop(page)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => stops(page)).toBe(1)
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
  await expect(page.getByTestId('fold-summary')).toHaveText('1 tool')

  await fold.click()
  await page.clock.runFor(300)
  await expect(label).toHaveText('Bash')
  await expect(line.getByTestId('turn-label')).toHaveCount(0)
  await fold.click()
  await page.clock.runFor(300)
  await expect(line.getByTestId('turn-label')).toHaveCount(1)

  await emitEvent(page, 0, { type: 'tool_result', callId: 'b1', ok: true, summary: '' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'All pass.' })
  await expect(label).toHaveText('Waiting for response')
  await expect(line.getByTestId('turn-label')).toHaveCount(0)
})
