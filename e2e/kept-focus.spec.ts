import { expect, test, type Locator, type Page } from '@playwright/test'
import { QUESTIONS, distanceFromBottom, newSession, nextFrames, rowsMeasured, seedLongChat, setup } from './fixtures/control.js'
import { openGrid } from './fixtures/grid-apps.js'

const mock = (page: Page, what: 'stop' | 'wait' | 'ask' | 'question', id: string) =>
  page.evaluate(
    ([kind, sid, questions]) => {
      const m = (window as any).__mock
      if (kind === 'ask') return void m.requestApproval(sid, { kind: 'command', command: 'ls', cwd: '/tmp/alpha' })
      m.emit({ type: 'state_change', sessionId: sid, state: 'working' })
      if (kind === 'question') return m.emit({ type: 'question_request', sessionId: sid, requestId: `q${Math.random()}`, questions })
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

test('a button that goes away once it is pressed by key leaves the keyboard in its session (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await answersLate(page)
  for (const [what, button] of BUTTONS) {
    await leave(page)
    await mock(page, what, id)
    await pressed(page, page.getByTestId(button).first())
    await expect(page.getByTestId('chat-stream'), button).toBeFocused()
  }

  await mock(page, 'question', id)
  await page.getByTestId('question-other').focus()
  await page.keyboard.press('Enter')
  await page.getByTestId('question-other-input').fill('Bibimbap')
  await pressed(page, page.getByTestId('question-submit'))
  await expect(page.getByRole('region', { name: 'Conversation' })).toBeFocused()
})

test('a second Enter answers no request the person has not seen, and sends no draft (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await page.getByTestId('prompt-input').fill('half a thought')
  await page.evaluate((sid) => {
    const m = (window as any).__mock
    const ask = (command: string) => m.requestApproval(sid, { kind: 'command', command, cwd: '/tmp/alpha' }, command)
    const answer = m.agents.respondApproval
    m.agents.respondApproval = async (asked: { requestId: string }) => {
      const answered = answer(asked)
      if (asked.requestId === 'ls') ask('rm -rf build')
      return answered
    }
    ask('ls')
  }, id)
  const detail = page.getByTestId('approval-detail')
  await expect(detail).toContainText('ls')
  await page.getByTestId('approve-allow').focus()
  await page.keyboard.press('Enter')
  await expect(detail).toContainText('rm -rf build')
  await page.keyboard.press('Enter')
  const answers = () => page.evaluate(() => (window as any).__mock.approvalAnswers.map((a: { requestId: string }) => a.requestId))
  expect(await answers()).toEqual(['ls'])

  await page.keyboard.press('n')
  await expect(detail).toHaveCount(0)
  await page.keyboard.press('Enter')
  expect(await answers()).toEqual(['ls', 'rm -rf build'])
  await expect(page.getByTestId('prompt-input')).toHaveValue('half a thought')
})

test('a stop that turns into a wait while its Continue has the keyboard keeps it in the session (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await mock(page, 'stop', id)
  await page.getByTestId('stop-note-continue').focus()
  await page.evaluate((sid) => (window as any).__mock.emit({ type: 'interruption', sessionId: sid, interruption: { reason: 'network', at: Date.now(), autoContinue: { tries: 1 } } }), id)
  await expect(page.getByTestId('stop-note-continue')).toHaveCount(0)
  await expect(page.getByTestId('chat-stream')).toBeFocused()
})

test('Stop still gives the keyboard to the message box as the turn ends (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await page.getByTestId('turn-stop').focus()
  await page.evaluate((sid) => (window as any).__mock.emit({ type: 'turn_complete', sessionId: sid }), id)
  await expect(page.getByTestId('turn-stop')).toHaveCount(0)
  await expect(page.getByTestId('prompt-input')).toBeFocused()
})

test('the keys scroll the conversation after a kept focus, and after a click in it, which takes no focus (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await newSession(page, 'alpha', 'one')
  await seedLongChat(page, id)
  const stream = page.getByTestId('chat-stream')
  const toTheEnd = () => distanceFromBottom(stream)
  const scrollsUp = async () => {
    await rowsMeasured(page, stream)
    const before = await toTheEnd()
    await page.keyboard.press('PageUp')
    await expect.poll(toTheEnd).toBeGreaterThan(before + 2)
    await expect
      .poll(async () => {
        const from = await toTheEnd()
        await nextFrames(page)
        return (await toTheEnd()) - from
      })
      .toBe(0)
  }
  await mock(page, 'stop', id)
  await pressed(page, page.getByTestId('stop-note-done'))
  await expect(stream).toBeFocused()
  await expect.poll(toTheEnd).toBeLessThan(2)
  await scrollsUp()

  await leave(page)
  await stream.click({ position: { x: 20, y: 200 } })
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true)
  await scrollsUp()
})

test('the keyboard in a conversation goes on to the next one shown', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const [a, b] = [await newSession(page, 'alpha', 'one'), await newSession(page, 'alpha', 'two')]
  const stream = page.getByTestId('chat-stream')
  await mock(page, 'stop', b)
  await pressed(page, page.getByTestId('stop-note-done'))
  await expect(stream).toBeFocused()
  await page.evaluate((id) => (window as any).__store.getState().focusSession(id), a)
  await expect(stream).toContainText('one')
  await expect(stream).toBeFocused()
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
  await page.evaluate(([one, other]) => {
    const m = (window as any).__mock
    m.emit({ type: 'session_title', sessionId: one, title: 'named too', auto: false })
    m.emit({ type: 'state_change', sessionId: other, state: 'working' })
  }, [a, b] as const)
  await expect(right!.getByTestId('stop-note-done')).toHaveCount(0)
  await expect(right!.getByTestId('chat-stream')).toBeFocused()
  await expect(left!.getByTestId('chat-stream')).not.toBeFocused()
})

test('in the inbox it leaves the keyboard in the inbox, not in the session behind it (#3460)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const [other, behind] = [await newSession(page, 'alpha', 'one'), await newSession(page, 'alpha', 'two')]
  await mock(page, 'stop', other)
  await page.getByTestId('counter').click()
  for (const [what, id, button] of [
    ['stop', other, `inbox-continue-${other}`],
    ['stop', other, `inbox-done-${other}`],
    ['ask', behind, 'approve-allow'],
  ] as const) {
    await mock(page, what, id)
    await pressed(page, page.getByTestId('inbox').getByTestId(button))
    await expect(page.getByTestId('inbox')).toBeFocused()
  }
})

test.describe('on a touch screen, in a small panel', () => {
  test.use({ hasTouch: true, viewport: { width: 1280, height: 320 } })

  test('a finger’s press moves no focus and leaves the message box folded (#3460)', async ({ page }) => {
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
      expect(await panel.evaluate((el) => el.contains(document.activeElement)), button).toBe(false)
    }
  })
})
