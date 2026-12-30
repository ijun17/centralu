import { expect, test, type Locator, type Page } from '@playwright/test'
import { QUESTIONS, newSession, setup } from './fixtures/control.js'
import { openGrid } from './fixtures/grid-apps.js'

const mock = (page: Page, what: 'stop' | 'wait' | 'ask' | 'question', id: string) =>
  page.evaluate(
    ([kind, sid, questions]) => {
      const m = (window as any).__mock
      if (kind === 'ask') return void m.requestApproval(sid, { kind: 'command', command: 'ls', cwd: '/tmp/alpha' })
      m.emit({ type: 'state_change', sessionId: sid, state: 'working' })
      if (kind === 'question') return m.emit({ type: 'question_request', sessionId: sid, requestId: 'q1', questions })
      m.emit({ type: 'interruption', sessionId: sid, interruption: { reason: 'network', at: Date.now(), detail: 'lost', ...(kind === 'wait' ? { autoContinue: { tries: 1 } } : {}) } })
      m.emit({ type: 'error', sessionId: sid, error: { code: 'internal', message: 'lost', retryable: true } })
    },
    [what, id, QUESTIONS.slice(0, 1)] as const,
  )

const BUTTONS = [
  ['wait', 'auto-continue-stop'],
  ['stop', 'stop-note-continue'],
  ['stop', 'stop-note-done'],
  ['ask', 'approve-allow'],
  ['ask', 'approve-deny'],
  ['question', 'question-option'],
] as const

const answersLate = (page: Page) =>
  page.evaluate(() => {
    const { agents } = (window as any).__mock
    for (const call of ['respondApproval', 'answerQuestion']) {
      const answer = agents[call]
      agents[call] = async (asked: unknown) => {
        for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r))
        return answer(asked)
      }
    }
  })

const leave = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

async function gone(button: Locator, press: () => Promise<void>) {
  await expect(button).toBeEnabled()
  await press()
  await expect(button).toHaveCount(0)
}

const pressed = (page: Page, button: Locator) =>
  gone(button, async () => {
    await button.focus()
    await page.keyboard.press('Enter')
  })

test('a button that goes away once it is pressed by key leaves the keyboard in the message box (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await answersLate(page)
  for (const [what, button] of BUTTONS) {
    await leave(page)
    await mock(page, what, id)
    await pressed(page, page.getByTestId(button).first())
    await expect(page.getByTestId('prompt-input'), button).toBeFocused()
  }

  await mock(page, 'question', id)
  await page.getByTestId('question-other').click()
  await page.getByTestId('question-other-input').fill('Bibimbap')
  await pressed(page, page.getByTestId('question-submit'))
  await expect(page.getByTestId('prompt-input')).toBeFocused()
})

test('a button that stays keeps the keyboard while its session goes on, and so does one of the panel beside it (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const [a, b] = [await newSession(page, 'alpha', 'one'), await newSession(page, 'alpha', 'two')]
  await openGrid(page, [a, b])
  await mock(page, 'stop', a)
  await mock(page, 'stop', b)
  const [left, right] = [a, b].map((id) => page.getByTestId(`grid-panel-${id}`))
  await right!.getByTestId('stop-note-done').focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await page.evaluate((id) => (window as any).__mock.emit({ type: 'session_title', sessionId: id, title: 'named again', auto: false }), b)
  await expect(right!.getByTestId('session-name')).toHaveText('named again')
  await expect(right!.getByTestId('stop-note-done')).toBeFocused()
  await pressed(page, right!.getByTestId('stop-note-done'))
  await expect(right!.getByTestId('prompt-input')).toBeFocused()
  await expect(left!.getByTestId('prompt-input')).not.toBeFocused()
})

test('in the inbox it leaves the keyboard in the inbox, not in the session behind it (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await mock(page, 'stop', id)
  await page.getByTestId('counter').click()
  for (const button of [`inbox-continue-${id}`, `inbox-done-${id}`]) {
    await mock(page, 'stop', id)
    await pressed(page, page.getByTestId(button))
    await expect(page.getByTestId('inbox')).toBeFocused()
    expect(await page.evaluate(() => (window as any).__store.getState().composerFocusFor)).toBeNull()
  }
})

test.describe('on a touch screen, in a small panel', () => {
  test.use({ hasTouch: true, viewport: { width: 1280, height: 320 } })

  test('a finger’s press leaves the message box folded and without the focus (#3460)', async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    const id = await newSession(page, 'alpha', 'one')
    await openGrid(page, [id, await newSession(page, 'alpha', 'two')])
    const panel = page.getByTestId(`grid-panel-${id}`)
    for (const [what, button] of BUTTONS) {
      await leave(page)
      await mock(page, what, id)
      const it = panel.getByTestId(button).first()
      await gone(it, () => it.tap())
      await expect(panel.getByTestId('composer-shell')).not.toHaveAttribute('data-up', 'true')
      await expect(panel.getByTestId('prompt-input'), button).not.toBeFocused()
    }
  })
})
