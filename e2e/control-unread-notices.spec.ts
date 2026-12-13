import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, injectApproval, emitEvent, watchAppearance, unstar } from './fixtures/control.js'

async function sessionIds(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window as any).__mock.sessions.values()].map((s: { id: string }) => s.id))
}

const doneNotices = (page: Page) =>
  page.evaluate(() =>
    ((window as any).__store.getState().notices as { sessionId: string; kind: string }[])
      .filter((n) => n.kind === 'done')
      .map((n) => n.sessionId),
  )

test('Unread indicator and marking as read (T5-6, FR-16)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await newSession(page, 'alpha', 'A task')
  await newSession(page, 'beta', 'B task')

  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'Here are the results' })
  const sessionId = await page.evaluate(() => {
    const m = (window as any).__mock
    return [...(m as any).sessions.values()][0].id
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

test("A gust does not blow when an off-screen session finishes — that is the notice's job", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const [first] = (await sessionIds(page)) as [string]

  const blew = await watchGust(page)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect.poll(() => doneNotices(page)).toEqual([first])
  await expect(page.getByTestId('inbox-peek')).toHaveText(/ finished$/)
  await expect(page.getByTestId('notice')).toHaveCount(0)
  expect(await blew()).toBe(false)
})

test('A finished notice goes away when that session starts another turn', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const [first] = (await sessionIds(page)) as [string]

  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect.poll(() => doneNotices(page)).toEqual([first])

  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await expect.poll(() => doneNotices(page)).toEqual([])
})

test('A finished notice goes away when that session is deleted', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const [first] = (await sessionIds(page)) as [string]

  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect.poll(() => doneNotices(page)).toEqual([first])

  await unstar(page, first)
  await page.getByTestId(`session-menu-${first}`).click()
  await page.getByTestId(`delete-session-${first}`).click()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${first}`)).toBeHidden()

  await expect.poll(() => doneNotices(page)).toEqual([])
})

test("Another session's finished notice stays when this session starts working or is deleted", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  await newSession(page, 'alpha', 'third')
  const [first, second] = (await sessionIds(page)) as [string, string]

  await emitEvent(page, 0, { type: 'turn_complete' })
  await emitEvent(page, 1, { type: 'turn_complete' })
  await expect.poll(() => doneNotices(page)).toEqual([first, second])

  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await expect.poll(() => doneNotices(page)).toEqual([second])

  await unstar(page, first)
  await page.getByTestId(`session-menu-${first}`).click()
  await page.getByTestId(`delete-session-${first}`).click()
  await page.getByTestId('confirm-delete-yes').click()
  await expect(page.getByTestId(`session-row-${first}`)).toBeHidden()
  await expect.poll(() => doneNotices(page)).toEqual([second])
})

test('When the app is in the background, the notice persists even if the session being watched finishes', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await page.evaluate(() => window.dispatchEvent(new Event('blur')))

  const blew = await watchGust(page)
  await emitEvent(page, 0, { type: 'turn_complete' })

  const [work] = (await sessionIds(page)) as [string]
  await expect.poll(() => doneNotices(page)).toEqual([work])
  expect(await blew()).toBe(false)

  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByTestId('inbox-peek')).toHaveText(/ finished$/)
  await expect.poll(() => doneNotices(page), { timeout: 15_000 }).toEqual([])
})

test('Finishing while away also calls out with a sound — it does not wait for everything to finish', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')

  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await emitEvent(page, 0, { type: 'turn_complete' })

  await expect
    .poll(() =>
      page.evaluate(() => (window as never as { __mock: { alerts: { kind: string }[] } }).__mock.alerts),
    )
    .toEqual([{ kind: 'done', sound: true }])
})

test('When it is right in front of the person, only the notice stays and no sound plays', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')

  await emitEvent(page, 0, { type: 'turn_complete' })

  await expect.poll(async () => (await doneNotices(page)).length).toBe(1)
  expect(
    await page.evaluate(() => (window as never as { __mock: { alerts: unknown[] } }).__mock.alerts.length),
  ).toBe(0)
})

test('The notice of a session off screen does not disappear on its own over time', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const [first] = (await sessionIds(page)) as [string]

  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect.poll(() => doneNotices(page)).toEqual([first])

  for (let i = 0; i < 2; i++) {
    await page.evaluate((n) => (window as any).__store.getState().setToast(`time passing ${n}`), i)
    await expect(page.getByTestId('toast')).toBeVisible()
    await expect(page.getByTestId('toast')).toBeHidden({ timeout: 30_000 })
    expect(await doneNotices(page)).toEqual([first])
  }
})

test('The notice is done with once that session is being viewed and its line has folded', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const [first] = (await sessionIds(page)) as [string]

  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect.poll(() => doneNotices(page)).toEqual([first])

  await page.evaluate((id) => (window as any).__store.getState().focusSession(id), first)
  await expect.poll(() => doneNotices(page), { timeout: 15_000 }).toEqual([])
})

test('The inbox opens a finished session, and no card stands over the page', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const [first] = (await sessionIds(page)) as [string]

  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'all done here' })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect.poll(() => doneNotices(page)).toEqual([first])
  await expect(page.getByTestId('notice')).toHaveCount(0)
  await expect(page.getByTestId('notices')).toHaveCount(0)

  await page.getByTestId('counter').click()
  await page.getByTestId(`inbox-item-${first}`).click()
  await page.getByTestId('pane-open-session').click()
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(first)
  await expect.poll(() => doneNotices(page), { timeout: 15_000 }).toEqual([])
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

test('The same session finishing multiple times still produces only one notice', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const [first] = (await sessionIds(page)) as [string]

  await emitEvent(page, 0, { type: 'turn_complete' })
  await emitEvent(page, 0, { type: 'turn_complete' })
  await emitEvent(page, 0, { type: 'turn_complete' })

  await expect.poll(() => doneNotices(page)).toEqual([first])
})

test('Moving to an already-finished session does not trigger a gust', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')

  const blewAtFinish = await watchGust(page)
  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect.poll(async () => (await doneNotices(page)).length).toBe(1)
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
