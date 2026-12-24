import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, injectApproval, emitEvent, watchAppearance } from './fixtures/control.js'

async function sessionIds(page: Page): Promise<string[]> {
  return page.evaluate(() => [...(window as any).__mock.heldSessions.values()].map((s: { id: string }) => s.id))
}

const finished = (page: Page, id: string) => expect.poll(() => page.evaluate((sid) => (window as any).__store.getState().sessions[sid].state, id)).toBe('waiting_input')

const stopTurn = (page: Page, sessionIdx: number, at: number) =>
  page.evaluate(
    ({ idx, when }) => {
      const m = (window as any).__mock
      const sessionId = [...m.heldSessions.keys()][idx]
      m.emit({ type: 'message_delta', sessionId, role: 'assistant', text: `stopped at ${when}` })
      m.emit({ type: 'interruption', sessionId, interruption: { reason: 'network', at: when } })
      m.emit({ type: 'state_change', sessionId, state: 'waiting_input' })
    },
    { idx: sessionIdx, when: at },
  )

const alertInFront = (page: Page) =>
  page.evaluate(() => {
    const s = (window as any).__store.getState()
    s.setNotifyPolicy({ ...s.prefs.notifyPolicy, whenFocused: true, sound: true })
  })
const alerts = (page: Page) => page.evaluate(() => (window as any).__mock.alerts as { kind: string; sound: boolean }[])

test('A stop of the session on screen is seen as it comes and is never told of; one that comes while the app is in the background waits in the Inbox until it is back (#3098)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  await alertInFront(page)

  await stopTurn(page, 0, 1)
  await expect(page.getByTestId('stop-note')).toBeVisible()
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
  expect(await alerts(page)).toEqual([])

  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await stopTurn(page, 0, 2)
  await expect(page.getByTestId('count-waiting')).toHaveText('1')
  await expect.poll(() => alerts(page)).toHaveLength(1)

  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(page.getByTestId('count-waiting')).toHaveText('0')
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

test("A gust does not blow when an off-screen session finishes, and nothing else tells of it", async ({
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

  await alertInFront(page)

  await injectApproval(page, 0, { tool: 'Bash', command: 'rm -rf /tmp/x' })

  await expect.poll(() => alerts(page)).toEqual([{ kind: 'approval', sound: true }])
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
