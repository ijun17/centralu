import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './fixtures/project-screen.js'

async function longSearchableSession(page: Page, needle = 'needle from the early conversation') {
  await setup(page, ['/tmp/alpha'])
  const target = await newSession(page, 'alpha')
  const other = await newSession(page, 'alpha')
  await page.evaluate(
    ({ target, needle }) => {
      const m = (window as any).__mock
      m.heldMessages.set(
        target,
        Array.from({ length: 260 }, (_, i) => ({
          sessionId: target,
          seq: i + 1,
          role: 'assistant',
          kind: 'text',
          payload: { text: i === 39 ? needle : `conversation row ${i + 1}` },
          ts: i + 1,
        })),
      )
      m.searchResults = [{ sessionId: target, seq: 40, snippet: needle }]
    },
    { target, needle },
  )
  await page.getByTestId(`session-row-${other}`).click()
  return { target, other, needle }
}

async function openHit(page: Page, needle: string) {
  await page.getByTestId('search-button').click()
  await page.getByTestId('palette-input').fill('needle')
  await page.getByTestId('palette-item-message').click()
  await expect(page.getByTestId('command-palette')).toBeHidden()
  await expect(page.locator('[data-search-hit="true"]')).toContainText(needle)
}

async function expectLandedOnHit(page: Page, needle: string) {
  const hit = page.locator('[data-search-hit="true"]')
  await expect(hit).toBeInViewport()
  await expect
    .poll(() =>
      page.evaluate(() => {
        const stream = document.querySelector<HTMLElement>('[data-testid="chat-stream"]')!
        return stream.scrollHeight - stream.scrollTop - stream.clientHeight
      }),
    )
    .toBeGreaterThan(200)
  await expect(hit).toContainText(needle)
}

test('a search hit beyond the newest history page loads, highlights, and holds its message (#590)', async ({ page }) => {
  const { target, needle } = await longSearchableSession(page)
  await openHit(page, needle)
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(target)
  await expectLandedOnHit(page, needle)

  await page.evaluate((sessionId) => (window as any).__mock.emit({ type: 'message_delta', sessionId, role: 'assistant', text: 'later line' }), target)
  await expectLandedOnHit(page, needle)
})

test('a search hit opens an asleep session without waking it (#590)', async ({ page }) => {
  const { target, needle } = await longSearchableSession(page)
  await page.evaluate((sid) => {
    const m = (window as any).__mock
    const store = (window as any).__store
    m.heldSessions.get(sid).live = false
    store.setState({ sessions: { ...store.getState().sessions, [sid]: { ...store.getState().sessions[sid], live: false } } })
  }, target)

  await openHit(page, needle)
  expect(await page.evaluate(() => [...(window as any).__mock.resumeCalls])).toEqual([])
  expect(await page.evaluate((sid) => (window as any).__store.getState().sessions[sid].live, target)).toBe(false)
  await expect(page.getByTestId('dormant-note')).toHaveCount(0)
  await expectLandedOnHit(page, needle)
})

test('a search hit repositions an already open session and clears only when it is scrolled (#590)', async ({ page }) => {
  const { target, needle } = await longSearchableSession(page)
  await page.getByTestId(`session-row-${target}`).click()
  await expect(page.getByTestId('chat-stream')).toBeVisible()

  await openHit(page, needle)
  await expectLandedOnHit(page, needle)

  await page.getByTestId('chat-stream').hover()
  await page.mouse.wheel(0, 240)
  await expect(page.locator('[data-search-hit="true"]')).toHaveCount(0)
})

test('a short conversation that fits the window shows every row of it, opened by a search hit and without one', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1600 })
  await setup(page, ['/tmp/alpha'])
  const target = await newSession(page, 'alpha')
  const other = await newSession(page, 'alpha')
  await page.evaluate((id) => {
    const m = (window as any).__mock
    m.heldMessages.set(
      id,
      Array.from({ length: 20 }, (_, i) => ({ sessionId: id, seq: i + 1, role: 'assistant', kind: 'text', payload: { text: i === 1 ? 'needle' : `row ${i + 1}` }, ts: i + 1 })),
    )
    m.searchResults = [{ sessionId: id, seq: 2, snippet: 'needle' }]
  }, target)
  const rows = page.getByTestId('chat-stream').locator('[data-index]')
  for (const opened of ['first', 'again']) {
    await page.getByTestId(`session-row-${other}`).click()
    await expect(rows, opened).toHaveCount(0)
    await openHit(page, 'needle')
    await expect(rows, opened).toHaveCount(20)
  }
  await page.getByTestId(`session-row-${other}`).click()
  await page.evaluate((id) => {
    const st = (window as any).__store.getState()
    st.clearSearchTarget(id, st.searchTargets[id].at)
  }, target)
  await page.getByTestId(`session-row-${target}`).click()
  await expect(rows).toHaveCount(20)
})
