import { expect, test, type Page } from '@playwright/test'
import { bubble, mailLine, party, seed, twoSessions } from './fixtures/mail-lines.js'
import { openGrid } from './fixtures/panel.js'

const answered = async (page: Page, sid: string): Promise<{ ask: string; answer: string }> => {
  const ask = await seed(page, { from: party(sid, 'this'), body: 'Which branch should it go to? The release is near.', needsReply: true })
  const answer = await page.evaluate(async (id) => {
    const { mail } = (window as any).__mock
    await mail.answer({ id, text: 'a hotfix' })
    return (await mail.read({ id })).chain.at(-1).id as string
  }, ask)
  return { ask, answer }
}

const longAgo = (page: Page, sid: string, ask: string, answer: string) =>
  page.evaluate(
    ([s, asked, given]) => {
      const m = (window as any).__mock
      const mark = (messageId: string, sent: boolean) => ({ type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: 'A mail', ...(sent ? { sent } : {}), mail: [{ messageId }] })
      m.heldMessages.set(
        s,
        Array.from({ length: 400 }, (_, i) => {
          const seq = i + 1
          const row = { sessionId: s, seq, ts: seq }
          if (seq === 5) return { ...row, role: 'system', kind: 'marker', payload: mark(asked, true) }
          if (seq === 400) return { ...row, role: 'system', kind: 'marker', payload: mark(given, false) }
          return { ...row, role: 'assistant', kind: 'text', payload: { text: `Answer ${seq}` } }
        }),
      )
      const st = (window as any).__store
      const { chat, history } = st.getState()
      st.setState({ chat: { ...chat, [s]: [] }, history: { ...history, [s]: undefined }, held: {} })
      return st.getState().loadHistory(s)
    },
    [sid, ask, answer] as const,
  )

const line = (page: Page, answer: string) => bubble(page, answer).getByTestId('answered-question')
const go = (page: Page, answer: string) => bubble(page, answer).getByTestId('answered-question-go')

test('The person’s answer has the question’s first sentence on top, and a press goes to the question on screen (#3084)', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 500 })
  const { sid } = await twoSessions(page)
  const { ask, answer } = await answered(page, sid)
  await mailLine(page, sid, [ask], true)
  await page.evaluate(([s, text]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text }), [sid, Array.from({ length: 60 }, (_, i) => `Line ${i}`).join('\n\n')] as const)
  await mailLine(page, sid, [answer])
  await expect(line(page, answer)).toHaveText('Which branch should it go to?')
  await expect(bubble(page, ask)).not.toBeInViewport()
  await go(page, answer).click()
  await expect(bubble(page, ask)).toBeInViewport()
})

for (const where of ['the focus view', 'a grid panel'] as const) {
  test(`A press goes to a question whose part of the conversation is not loaded, in ${where} (#3084)`, async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 700 })
    const { other, sid } = await twoSessions(page)
    const { ask, answer } = await answered(page, sid)
    await longAgo(page, sid, ask, answer)
    if (where === 'a grid panel') await openGrid(page, [sid, other])
    await expect(bubble(page, answer)).toBeVisible()
    await expect(bubble(page, ask)).toHaveCount(0)
    await go(page, answer).click()
    await expect(bubble(page, ask)).toBeInViewport()
    await expect(page.getByTestId(`grid-panel-${sid}`)).toHaveCount(where === 'a grid panel' ? 1 : 0)
  })
}

test('A press at the bottom of a working session still goes to a question that is not loaded, though its next words come first (#3084)', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 700 })
  const { sid } = await twoSessions(page)
  const { ask, answer } = await answered(page, sid)
  await longAgo(page, sid, ask, answer)
  await expect(go(page, answer)).toBeInViewport()
  await page.evaluate(() => {
    const { messages } = (window as any).__mock
    const load = messages.load.bind(messages)
    const held = new Promise<void>((r) => ((window as any).__release = r))
    messages.load = async (q: unknown) => {
      await held
      return load(q)
    }
  })
  await go(page, answer).evaluate((el: HTMLElement, [s, text]) => {
    for (const type of ['pointerdown', 'pointerup']) el.dispatchEvent(new PointerEvent(type, { bubbles: true }))
    el.click()
    ;(window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text })
  }, [sid, Array.from({ length: 30 }, (_, i) => `Line ${i}`).join('\n\n')] as const)
  await expect(page.getByText('Line 29', { exact: true })).toBeInViewport()
  await page.evaluate(() => (window as any).__release())
  await expect(bubble(page, ask)).toBeInViewport()
})

test('Where the question’s place cannot be had, its sentence stands as text that takes no press (#3084)', async ({ page }) => {
  const { sid } = await twoSessions(page)
  const { ask, answer } = await answered(page, sid)
  await page.evaluate(() => {
    ;(window as any).__mock.messages.mailRow = async () => {
      throw new Error('Unknown method: messages.mailRow')
    }
  })
  await longAgo(page, sid, ask, answer)
  await expect(line(page, answer)).toHaveText('Which branch should it go to?')
  await expect(go(page, answer)).toHaveCount(0)
})
