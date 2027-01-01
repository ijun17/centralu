import { test, expect } from '@playwright/test'
import { setup, newSession, emitEvent, QUESTIONS } from './fixtures/control.js'

test('Clicking the option of a single-choice question answers at once, with no Answer click (#543)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })

  await expect(page.getByTestId('question-card')).toBeVisible()
  await expect(page.getByTestId('question-card')).toContainText('Warm')

  await page.getByTestId('question-option').filter({ hasText: 'Ramen' }).click()

  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: Ramen')
  await expect(page.getByTestId('question-card')).toHaveCount(0)
})

test('Enter on a focused option of a single-choice question answers it (#543)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })

  const option = page.getByTestId('question-option').filter({ hasText: 'Kimbap' })
  await expect(option).toBeVisible()
  await option.focus()
  await expect(option).toBeFocused()
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: Kimbap')
  await expect(page.getByTestId('question-card')).toHaveCount(0)
})

test('Two clicks, or a click and Enter, on a single-choice option send one answer even on a slow host (#543)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await page.evaluate(() => {
    const m = (window as any).__mock
    const calls: unknown[] = []
    ;(window as any).__answerCalls = calls
    const real = m.agents.answerQuestion.bind(m.agents)
    m.agents.answerQuestion = async (...args: unknown[]) => {
      calls.push(args)
      await new Promise((r) => setTimeout(r, 400))
      return real(...args)
    }
  })
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })

  await page.getByTestId('question-option').filter({ hasText: 'Kimbap' }).evaluate((el) => {
    ;(el as HTMLButtonElement).click()
    ;(el as HTMLButtonElement).click()
  })
  await page.getByTestId('question-option').filter({ hasText: 'Ramen' }).click()
  await page.keyboard.press('Enter')

  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: Kimbap')
  await expect(page.getByTestId('question-card')).toHaveCount(0)
  expect(await page.evaluate(() => (window as any).__answerCalls.length)).toBe(1)
  await expect(page.getByTestId('chat-stream')).not.toContainText('Answer received: Ramen')
})

test('An answer that outlives its call budget is not reported as failed: the card says it is still sending until the question resolves (#2944)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await page.evaluate(() => {
    const m = (window as any).__mock
    m.agents.answerQuestion = async () => {
      throw Object.assign(new Error('RPC timed out: agents.answerQuestion'), { code: 'timeout', retryable: true, sent: true })
    }
  })
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })

  await page.getByTestId('question-option').filter({ hasText: 'Ramen' }).click()

  const card = page.getByTestId('question-card')
  await expect(card).toContainText('Still sending your answer — Centralu is slow to respond')
  await expect(page.getByTestId('question-submit')).toBeDisabled()
  await expect(page.getByTestId('question-submit')).toHaveText('Sending…')
  await expect(page.getByText('RPC timed out')).toHaveCount(0)

  await emitEvent(page, 0, { type: 'question_resolved', requestId: 'q1' })
  await expect(card).toHaveCount(0)
})

test('A single-choice question still opens "Other" without sending, and Answer sends the typed text (#543)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })

  await page.getByTestId('question-other').click()
  await expect(page.getByTestId('question-other-input')).toBeFocused()
  await expect(page.getByTestId('question-card')).toBeVisible()
  await expect(page.getByTestId('chat-stream')).not.toContainText('Answer received')

  await page.getByTestId('question-other-input').fill('Something else')
  await page.getByTestId('question-submit').click()
  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: Something else')
})

test('A multiple-choice question keeps Answer: picking options sends nothing (#543)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, {
    type: 'question_request',
    requestId: 'q1',
    questions: [{ ...QUESTIONS[0], multiSelect: true }],
  })

  await page.getByTestId('question-option').filter({ hasText: 'Kimbap' }).click()
  await page.getByTestId('question-option').filter({ hasText: 'Ramen' }).click()
  await expect(page.getByTestId('question-card')).toBeVisible()
  await expect(page.getByTestId('chat-stream')).not.toContainText('Answer received')

  await page.getByTestId('question-submit').click()
  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: Kimbap+Ramen')
})

test('Multiple questions split into tabs, and sending requires answering all of them', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: QUESTIONS })

  await expect(page.getByTestId('question-tabs')).toBeVisible()
  await expect(page.getByTestId('question-card')).not.toContainText('What about something to drink?')

  await page.getByTestId('question-option').filter({ hasText: 'Kimbap' }).click()
  await expect(page.getByTestId('question-submit')).toBeDisabled()
  await expect(page.getByTestId('question-tab-0')).toHaveAttribute('data-answered', 'true')
  await expect(page.getByTestId('question-tab-1')).not.toHaveAttribute('data-answered', 'true')

  await page.getByTestId('question-tab-1').click()
  await page.getByTestId('question-option').filter({ hasText: 'Coffee' }).click()
  await expect(page.getByTestId('question-submit')).toBeEnabled()
  await page.getByTestId('question-submit').click()

  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: Kimbap | Coffee')
})

test('Switching tabs keeps what was picked and what was being typed', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: QUESTIONS })

  await page.getByTestId('question-other').click()
  await page.getByTestId('question-other-input').fill('a half-typed answer')
  await page.getByTestId('question-tab-1').click()
  await page.getByTestId('question-tab-0').click()
  await expect(page.getByTestId('question-other-input')).toHaveValue('a half-typed answer')
})

test('Picking "Other" and typing a custom answer sends exactly that', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })

  await page.getByTestId('question-other').click()
  await page.getByTestId('question-other-input').fill('Neither — noodles instead')
  await page.getByTestId('question-submit').click()

  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: Neither — noodles instead')
})

test('Picking "Other" and leaving it empty cannot be sent', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })

  await page.getByTestId('question-other').click()
  await expect(page.getByTestId('question-submit')).toBeDisabled()
})

test('While a question is open, text typed into the composer becomes its answer (#125)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })
  await expect(page.getByTestId('question-card')).toBeVisible()

  await expect(page.getByTestId('prompt-input')).toHaveAttribute('placeholder', /answer to the question/i)

  await page.getByTestId('prompt-input').fill('can you ask that again?')
  await page.getByTestId('prompt-input').press('Enter')

  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: can you ask that again?')
  await expect(page.getByTestId('question-card')).toHaveCount(0)
})

test('With multiple questions, sent text closes them, and a line records which (#174)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q2', questions: QUESTIONS })
  await expect(page.getByTestId('prompt-input')).toHaveAttribute('placeholder', /closes the question card/i)

  await page.getByTestId('prompt-input').fill('just handle it')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('chat-stream')).toContainText('Questions closed')
  await expect(page.getByTestId('chat-stream')).toContainText('"What should we have for lunch?", "What about something to drink?"')
})

test('A question that takes only its choices has no "Other", keeps its line breaks, and the message box says that a message closes it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'q')
  const only = { ...QUESTIONS[0]!, question: 'Lunch is at noon.\nWhat should we have?', choicesOnly: true }
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [only] })

  const card = page.getByTestId('question-card')
  await expect(card.getByTestId('question-option')).toHaveCount(2)
  await expect(card.getByTestId('question-other')).toHaveCount(0)
  await expect(card).toContainText('Click an option to answer')
  await expect(card).not.toContainText('write your own')
  expect(await card.getByText('Lunch is at noon.').evaluate((el) => (el as HTMLElement).innerText)).toBe(only.question)
  await expect(page.getByTestId('prompt-input')).toHaveAttribute('placeholder', /closes the question card/i)

  await card.getByTestId('question-option').filter({ hasText: 'Ramen' }).click()
  await expect(page.getByTestId('chat-stream')).toContainText('Answer received: Ramen')
})
