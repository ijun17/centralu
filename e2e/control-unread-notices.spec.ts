import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, injectApproval, emitEvent, watchAppearance } from './fixtures/control.js'

async function sessionIds(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window as any).__mock.heldSessions.values()].map((s: { id: string }) => s.id))
}

const finished = (page: Page, id: string) => expect.poll(() => page.evaluate((sid) => (window as any).__store.getState().sessions[sid].state, id)).toBe('waiting_input')

test('Unread indicator and marking as read', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await newSession(page, 'alpha', 'A task')
  await newSession(page, 'beta', 'B task')

  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'Here are the results' })
  const sessionId = await page.evaluate(() => {
    const m = (window as any).__mock
    return [...(m as any).heldSessions.values()][0].id
  })
  const row = page.getByTestId(`session-row-${sessionId}`)
  await expect(row).toHaveAttribute('data-unread', 'true')

  await row.click()
  await expect(row).not.toHaveAttribute('data-unread', 'true', { timeout: 8000 })

  const seqOf = () => page.evaluate((id) => (window as any).__store.getState().sessions[id] as { lastSeq: number }, sessionId)
  const before = await seqOf()
  await row.evaluate((el) => {
    const w = window as any
    w.__unreadSeen = el.getAttribute('data-unread') === 'true'
    new MutationObserver(() => {
      if (el.getAttribute('data-unread') === 'true') w.__unreadSeen = true
    }).observe(el, { attributes: true, attributeFilter: ['data-unread'] })
  })
  await emitEvent(page, 0, { type: 'tool_call', callId: 'watch-1', summary: { tool: 'Read', title: 'Read: b.ts', paths: [] } })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'more came in while watching' })
  await expect(page.getByText('more came in while watching')).toBeVisible()
  expect((await seqOf()).lastSeq).toBeGreaterThan(before.lastSeq)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect(await page.evaluate(() => (window as any).__unreadSeen)).toBe(false)
  expect(await row.evaluate((el) => el.isConnected)).toBe(true)
})

const watchGust = (page: Page) => watchAppearance(page, 'gust')

test('A gust blows once and disappears when the session being watched finishes', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await expect(page.getByTestId('gust')).toHaveCount(0)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('gust')).toBeVisible()

  await expect(page.getByTestId('gust')).toHaveCount(0, { timeout: 3000 })
})

test("A gust does not blow when an off-screen session finishes, and nothing else tells of it: only its unread row", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const [first] = (await sessionIds(page)) as [string]

  const blew = await watchGust(page)
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'all done' })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await finished(page, first)
  await expect(page.getByTestId(`session-row-${first}`)).toHaveAttribute('data-unread', 'true')
  await expect(page.getByTestId('inbox-peek')).not.toHaveAttribute('data-open')
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  expect(await blew()).toBe(false)
})

test('When the app is in the background, the session on screen finishing blows no gust, sounds nothing and notifies nothing', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await page.evaluate(() => window.dispatchEvent(new Event('blur')))

  const blew = await watchGust(page)
  await emitEvent(page, 0, { type: 'turn_complete' })

  const [work] = (await sessionIds(page)) as [string]
  await finished(page, work)
  expect(await blew()).toBe(false)

  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByTestId('inbox-peek')).not.toHaveAttribute('data-open')
  expect(await page.evaluate(() => [(window as any).__mock.alerts, (window as any).__mock.notifications])).toEqual([[], []])
})

test('A pending approval also calls out with sound and the dock badge', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await page.evaluate(() => {
    const st = (window as never as { __store: { getState(): Record<string, never> } }).__store.getState()
    const s = st as unknown as { prefs: { notifyPolicy?: Record<string, boolean> }; setNotifyPolicy(p: unknown): void }
    s.setNotifyPolicy({ ...s.prefs.notifyPolicy, whenFocused: true, sound: true })
  })

  await injectApproval(page, 0, { tool: 'Bash', command: 'rm -rf /tmp/x' })

  await expect
    .poll(() =>
      page.evaluate(
        () => (window as never as { __mock: { alerts: { kind: string; sound: boolean }[] } }).__mock.alerts,
      ),
    )
    .toEqual([{ kind: 'approval', sound: true }])
})

test('Moving to an already-finished session does not trigger a gust', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')

  const blewAtFinish = await watchGust(page)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await finished(page, (await sessionIds(page))[0]!)
  expect(await blewAtFinish()).toBe(false)

  const blew = await watchGust(page)
  const moved = await page.evaluate(() => {
    const store = (window as never as { __store: { getState(): Record<string, never> } }).__store
    const st = store.getState() as unknown as {
      sessions: Record<string, { id: string }>
      focusedSessionId: string
      focusSession(id: string): void
    }
    const target = Object.values(st.sessions).find((x) => x.id !== st.focusedSessionId)!.id
    st.focusSession(target)
    const after = (store.getState() as unknown as { focusedSessionId: string }).focusedSessionId
    return { target, after }
  })
  expect(moved.after).toBe(moved.target)
  await expect(page.getByTestId('chat-stream')).toContainText('first')

  expect(await blew()).toBe(false)
})

test('Moving away and back does not make a past completion blow again', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')

  await emitEvent(page, 1, { type: 'turn_complete' })
  await expect(page.getByTestId('gust')).toBeVisible()
  await expect(page.getByTestId('gust')).toHaveCount(0, { timeout: 3000 })

  const swap = (i: number) =>
    page.evaluate((idx) => {
      const st = (window as never as { __store: { getState(): Record<string, never> } }).__store.getState()
      const list = Object.values(st.sessions as unknown as Record<string, { id: string }>)
      ;(st as unknown as { focusSession(id: string): void }).focusSession(list[idx]!.id)
    }, i)

  let blew = await watchGust(page)
  await swap(0)
  await expect(page.getByTestId('chat-stream')).toContainText('first')
  expect(await blew()).toBe(false)
  blew = await watchGust(page)
  await swap(1)
  await expect(page.getByTestId('chat-stream')).toContainText('second')
  expect(await blew()).toBe(false)
})
