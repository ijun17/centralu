import { expect, test, type Page } from '@playwright/test'
import { inboxRows } from './control.js'
import { newSession, setup } from './project-screen.js'
import { screenshots } from './screenshots.js'

type Mock = {
  emit(e: Record<string, unknown>): void
  requestApproval(id: string, d: Record<string, unknown>): Promise<unknown>
  heldSessions: Map<string, { lastSeq: number; lastReadSeq: number }>
}

async function twoSessions(page: Page): Promise<{ target: string; shown: string }> {
  await setup(page, ['/tmp/alpha'])
  const target = await newSession(page, 'alpha')
  const shown = await newSession(page, 'alpha')
  return { target, shown }
}

async function cutShort(page: Page, id: string, text: string) {
  await page.evaluate(
    ({ sid, t }) => {
      const m = (window as any).__mock as Mock
      m.emit({ type: 'state_change', sessionId: sid, state: 'working' })
      m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: t })
      m.emit({ type: 'interruption', sessionId: sid, interruption: { reason: 'interrupted', at: Date.now() } })
      m.emit({ type: 'state_change', sessionId: sid, state: 'waiting_input' })
    },
    { sid: id, t: text },
  )
}

const hostRead = (page: Page, id: string) =>
  page.evaluate((sid) => {
    const s = ((window as any).__mock as Mock).heldSessions.get(sid)!
    return { lastSeq: s.lastSeq, lastReadSeq: s.lastReadSeq }
  }, id)

const item = (page: Page, id: string) => page.getByTestId(`mail-waiting-${id}`)
const waitingCount = (page: Page) => page.getByTestId('count-waiting')
const doneHint = (page: Page) => page.getByTestId('inbox').locator('header').getByText(/^D\s*Done$/)

async function openInbox(page: Page) {
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toBeVisible()
}

export function inboxDoneTests() {
  test('an unread turn its tool cut short is listed and counted; read beside the list it stays, and opening and reading it takes it off', async ({ page }) => {
    const { target } = await twoSessions(page)
    await cutShort(page, target, 'halfway when you were elsewhere')
    await expect(waitingCount(page)).toContainText('1')

    await openInbox(page)
    await expect(item(page, target)).toBeVisible()
    await item(page, target).click()
    await expect(page.getByTestId('inbox-right')).toContainText('halfway when you were elsewhere')
    await expect(item(page, target)).toBeVisible()
    await page.getByTestId('pane-open-session').click()
    await expect(page.getByTestId('inbox')).toBeHidden()
    await expect(page.getByTestId('session-view')).toContainText('halfway when you were elsewhere')

    await expect.poll(async () => (await hostRead(page, target)).lastReadSeq).toBe((await hostRead(page, target)).lastSeq)
    await expect(waitingCount(page)).toContainText('0')
    await openInbox(page)
    await expect(item(page, target)).toHaveCount(0)
    await expect(page.getByTestId('inbox-empty')).toBeVisible()
  })

  test('Done by mouse takes the row off without opening the session, and the host keeps the read mark', async ({ page }) => {
    const { target, shown } = await twoSessions(page)
    await cutShort(page, target, 'half an answer')
    await openInbox(page)
    expect((await hostRead(page, target)).lastReadSeq).toBeLessThan((await hostRead(page, target)).lastSeq)

    await page.getByTestId(`inbox-done-${target}`).click()

    await expect(item(page, target)).toHaveCount(0)
    await expect(waitingCount(page)).toContainText('0')
    expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(shown)
    await expect(page.getByTestId('inbox')).toBeVisible()
    const after = await hostRead(page, target)
    expect(after.lastReadSeq).toBe(after.lastSeq)
    await page.evaluate(async () => {
      const st = (window as any).__store.getState()
      const list = await st.platform.sessions.list()
      ;(window as any).__listed = list
    })
    const listed = await page.evaluate((sid) => (window as any).__listed.find((s: any) => s.id === sid), target)
    expect(listed.lastReadSeq).toBe(listed.lastSeq)
  })

  test('Done by keyboard: d on the row under the cursor, without opening it; with no row left, the header no longer offers D (#2887)', async ({ page }) => {
    const { target, shown } = await twoSessions(page)
    await cutShort(page, target, 'half an answer')
    await page.keyboard.press('Meta+i')
    await expect(item(page, target)).toBeVisible()
    await expect(doneHint(page)).toBeVisible()

    await page.keyboard.press('d')

    await expect(item(page, target)).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(shown)
    expect((await hostRead(page, target)).lastReadSeq).toBe((await hostRead(page, target)).lastSeq)
    await expect(page.getByTestId('inbox-empty')).toBeVisible()
    await expect(doneHint(page)).toHaveCount(0)
  })

  test('Enter on a focused Done presses Done, and does not open the row', async ({ page }) => {
    const { target, shown } = await twoSessions(page)
    await cutShort(page, target, 'half an answer')
    await page.keyboard.press('Meta+i')
    await expect(item(page, target)).toBeVisible()

    await page.getByTestId(`inbox-done-${target}`).focus()
    await expect(page.getByTestId(`inbox-done-${target}`)).toBeFocused()
    await page.keyboard.press('Enter')

    await expect(item(page, target)).toHaveCount(0)
    await expect(page.getByTestId('inbox')).toBeVisible()
    expect(await page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(shown)
  })

  test('Done leaves the cursor on a row, and a second d takes the next one', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const a = await newSession(page, 'alpha')
    const b = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await cutShort(page, a, 'first')
    await cutShort(page, b, 'second')
    await page.keyboard.press('Meta+i')
    await expect(inboxRows(page)).toHaveCount(2)

    await page.keyboard.press('j')
    await page.keyboard.press('d')
    await expect(inboxRows(page)).toHaveCount(1)
    await page.keyboard.press('d')
    await expect(inboxRows(page)).toHaveCount(0)
  })

  test('a second stop brings a done session back', async ({ page }) => {
    const { target } = await twoSessions(page)
    await cutShort(page, target, 'first answer')
    await openInbox(page)
    await page.getByTestId(`inbox-done-${target}`).click()
    await expect(item(page, target)).toHaveCount(0)
    await expect(waitingCount(page)).toContainText('0')

    await cutShort(page, target, 'second answer')

    await expect(item(page, target)).toBeVisible()
    await expect(waitingCount(page)).toContainText('1')
  })

  test('approvals and errors are listed whether read or not, and only an error has Done, in its row and in the header (#2887)', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const approval = await newSession(page, 'alpha')
    const error = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await page.evaluate(
      ({ a, e }) => {
        const m = (window as any).__mock as Mock
        m.emit({ type: 'state_change', sessionId: e, state: 'working' })
        m.emit({ type: 'message_delta', sessionId: e, role: 'assistant', text: 'about to fail' })
        m.emit({ type: 'error', sessionId: e, error: { code: 'internal', message: 'boom', retryable: false } })
        void m.requestApproval(a, { kind: 'command', command: 'ls', cwd: '/tmp/alpha' })
      },
      { a: approval, e: error },
    )
    await page.evaluate(async ({ a, e }) => {
      const st = (window as any).__store.getState()
      await st.markRead(a)
      await st.markRead(e)
    }, { a: approval, e: error })
    expect((await hostRead(page, error)).lastReadSeq).toBe((await hostRead(page, error)).lastSeq)

    await expect(waitingCount(page)).toContainText('2')
    await openInbox(page)
    await expect(item(page, approval)).toBeVisible()
    await expect(item(page, error)).toBeVisible()
    await expect(page.getByTestId(`inbox-done-${approval}`)).toHaveCount(0)
    await expect(page.getByTestId(`inbox-done-${error}`)).toBeVisible()
    await expect(doneHint(page)).toHaveCount(0)
    await screenshots(page, 'inbox-approval-no-done-hint')
    await page.keyboard.press('d')
    await expect(item(page, approval)).toBeVisible()
    await expect(item(page, error)).toBeVisible()
    await page.keyboard.press('j')
    await expect(doneHint(page)).toBeVisible()
  })

  const fail = (page: Page, id: string, message: string) =>
    page.evaluate(
      ({ sid, m }) => {
        const mock = (window as any).__mock as Mock
        mock.emit({ type: 'state_change', sessionId: sid, state: 'working' })
        mock.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: 'working on it' })
        mock.emit({ type: 'error', sessionId: sid, error: { code: 'adapter_crashed', message: m, retryable: true } })
      },
      { sid: id, m: message },
    )
  const stateOf = (page: Page, id: string) => page.evaluate((sid) => (window as any).__store.getState().sessions[sid].state as string, id)
  const hostStateOf = (page: Page, id: string) => page.evaluate((sid) => (((window as any).__mock).heldSessions.get(sid).state as string), id)

  test('Done on an error row moves the session to idle and takes the row off; the error line stays; a new error marks it again (#1549)', async ({ page }) => {
    const { target } = await twoSessions(page)
    await fail(page, target, 'app-server exited (code 0)')
    await expect.poll(() => stateOf(page, target)).toBe('error')
    await openInbox(page)
    await expect(item(page, target)).toBeVisible()

    await page.getByTestId(`inbox-done-${target}`).click()

    await expect(item(page, target)).toHaveCount(0)
    await expect(waitingCount(page)).toContainText('0')
    expect(await stateOf(page, target)).toBe('idle')
    expect(await hostStateOf(page, target)).toBe('idle')
    await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), target)
    await expect(page.getByTestId('session-view').locator('[data-testid="msg-mark"][data-mark="failed"]')).toHaveText(['app-server exited (code 0)'])

    await fail(page, target, 'a second failure')
    await expect.poll(() => stateOf(page, target)).toBe('error')
    await expect(waitingCount(page)).toContainText('1')
  })

  test('Done by keyboard on an error row clears it', async ({ page }) => {
    const { target } = await twoSessions(page)
    await fail(page, target, 'boom')
    await page.keyboard.press('Meta+i')
    await expect(item(page, target)).toBeVisible()
    await page.keyboard.press('d')
    await expect(item(page, target)).toHaveCount(0)
    expect(await stateOf(page, target)).toBe('idle')
  })

  test('Done on the session itself clears its error and its inbox row (#1549)', async ({ page }) => {
    const { target } = await twoSessions(page)
    await fail(page, target, 'app-server exited (code 0)')
    await page.evaluate((sid) => ((window as any).__mock as Mock).emit({ type: 'interruption', sessionId: sid, interruption: { reason: 'network', at: Date.now(), detail: 'ECONNRESET' } }), target)
    await expect.poll(() => stateOf(page, target)).toBe('error')
    const mark = page.getByTestId(`session-row-${target}`).locator('[data-look]')
    await expect(mark).toHaveAttribute('data-look', 'stopped')

    await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), target)
    await expect(page.getByTestId('stop-note')).toBeVisible()
    await expect(mark).toHaveAttribute('data-look', 'finished')

    await page.getByTestId('stop-note-done').click()

    await expect(page.getByTestId('stop-note-done')).toHaveCount(0)
    expect(await stateOf(page, target)).toBe('idle')
    expect(await hostStateOf(page, target)).toBe('idle')
    await expect(waitingCount(page)).toContainText('0')
    await expect(page.getByTestId('session-view')).toContainText('app-server exited (code 0)')
    await expect(mark).toHaveAttribute('data-look', 'finished')
    await expect(page.getByTestId('stop-note-continue')).toBeVisible()
  })

  test('Done never forces idle: what the host did meanwhile stands, an approval card included (#1549 review)', async ({ page }) => {
    const { target } = await twoSessions(page)
    await fail(page, target, 'app-server exited (code 0)')
    await expect.poll(() => stateOf(page, target)).toBe('error')
    await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), target)
    await page.evaluate((sid) => {
      const mock = (window as any).__mock as Mock
      const sessions = (window as any).__store.getState().platform.sessions
      sessions.clearError = async () => {
        mock.emit({ type: 'state_change', sessionId: sid, state: 'working' })
        void mock.requestApproval(sid, { kind: 'command', command: 'ls', cwd: '/tmp/alpha' })
        return { cleared: false }
      }
    }, target)

    await page.getByTestId('stop-note-done').click()

    await expect.poll(() => stateOf(page, target)).toBe('waiting_approval')
    await expect(page.getByTestId('approval-card')).toBeVisible()
  })
}
