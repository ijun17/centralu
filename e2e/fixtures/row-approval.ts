import { expect, test, type Page } from '@playwright/test'
import { inboxRows } from './control.js'
import { newSession, setup } from './project-screen.js'

type Mock = {
  emit(e: Record<string, unknown>): void
  requestApproval(id: string, d: Record<string, unknown>, requestId?: string): string
  replaceApprovalUnseen(id: string, d: Record<string, unknown>, requestId: string): void
  approvalAnswers: { sessionId: string; requestId: string; decision: string }[]
  heldSessions: Map<string, { pendingApproval: { requestId: string } | null }>
}

const COMMAND = 'kill -TERM 40321 && rm -rf ./tmp/orphans'
const CWD = '/tmp/alpha'

async function twoSessions(page: Page): Promise<{ target: string; shown: string }> {
  await setup(page, ['/tmp/alpha'])
  const target = await newSession(page, 'alpha')
  const shown = await newSession(page, 'alpha')
  return { target, shown }
}

async function ask(page: Page, id: string, detail: Record<string, unknown>, requestId = 'r1') {
  await page.evaluate(
    ({ sid, d, rid }) => void ((window as any).__mock as Mock).requestApproval(sid, d, rid),
    { sid: id, d: detail, rid: requestId },
  )
}

const answers = (page: Page) => page.evaluate(() => ((window as any).__mock as Mock).approvalAnswers.slice())
const focused = (page: Page) => page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
const hostPending = (page: Page, id: string) =>
  page.evaluate((sid) => ((window as any).__mock as Mock).heldSessions.get(sid)?.pendingApproval?.requestId ?? null, id)

async function openInbox(page: Page) {
  await page.setViewportSize({ width: 800, height: 720 })
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toBeVisible()
}

export function rowApprovalTests() {
  test('the waiting list row says what is asked and opens its card over the list, the session left where it was', async ({ page }) => {
    const { target, shown } = await twoSessions(page)
    await ask(page, target, { kind: 'command', command: COMMAND, cwd: CWD })
    await openInbox(page)

    const what = page.getByTestId(`inbox-approval-what-${target}`)
    await expect(what).toContainText('Run')
    await expect(what).toContainText(COMMAND)
    await what.hover()
    await expect(page.getByTestId(`inbox-approval-tip-${target}`)).toContainText(COMMAND)
    await expect(page.getByTestId(`inbox-approval-tip-${target}`)).toContainText(CWD)

    await page.keyboard.press('y')
    expect(await answers(page)).toEqual([])
    await page.getByTestId(`inbox-approve-open-${target}`).click()
    await page.getByTestId('inbox-right').getByTestId('approve-allow').click()

    await expect.poll(() => answers(page)).toEqual([{ sessionId: target, requestId: 'r1', decision: 'allow' }])
    expect(await focused(page)).toBe(shown)
  })

  test('in the waiting list, y allows and n denies the row under the cursor, on its card beside the list', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const a = await newSession(page, 'alpha')
    const b = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await ask(page, a, { kind: 'command', command: 'ls', cwd: CWD }, 'ra')
    await ask(page, b, { kind: 'file_edit', path: 'src/app.ts', diffPreview: '+x', multi: false }, 'rb')
    await page.keyboard.press('Meta+i')
    await expect(page.locator('[data-testid^="inbox-approval-what-"]')).toHaveCount(2)

    const card = page.getByTestId('inbox-right')
    const saysOf = (id: string) => (id === a ? CWD : 'src/app.ts')
    const first = await inboxRows(page).first().getAttribute('data-testid')
    const firstId = first!.slice('mail-waiting-'.length)
    const secondId = firstId === a ? b : a
    await page.keyboard.press('j')
    await expect(card.getByTestId('approval-detail')).toContainText(saysOf(secondId))
    await expect(card.getByTestId('approve-deny')).toBeEnabled()
    await page.keyboard.press('n')
    await expect.poll(() => answers(page)).toEqual([{ sessionId: secondId, requestId: secondId === a ? 'ra' : 'rb', decision: 'deny' }])

    await page.keyboard.press('k')
    await expect(card.getByTestId('approval-detail')).toContainText(saysOf(firstId))
    await expect(card.getByTestId('approve-allow')).toBeEnabled()
    await page.keyboard.press('y')
    await expect.poll(async () => (await answers(page)).length).toBe(2)
    expect((await answers(page))[1]).toEqual({ sessionId: firstId, requestId: firstId === a ? 'ra' : 'rb', decision: 'allow' })
  })

  test('typing in the palette over the waiting list, or composing a syllable, answers nothing', async ({ page }) => {
    const { target } = await twoSessions(page)
    await ask(page, target, { kind: 'command', command: 'rm -rf build', cwd: CWD })
    await page.keyboard.press('Meta+i')
    await expect(page.getByTestId('inbox-right').getByTestId('approve-allow')).toBeEnabled()

    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByTestId('palette-input')).toBeFocused()
    await page.keyboard.type('yarn')
    await expect(page.getByTestId('palette-input')).toBeFocused()
    expect(await answers(page)).toEqual([])
    await expect(page.getByTestId('palette-input')).toHaveValue('yarn')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('palette-input')).toHaveCount(0)

    await expect(page.getByTestId('inbox')).toBeVisible()
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ㅛ', code: 'KeyY', isComposing: true, bubbles: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', code: 'KeyY', repeat: true, bubbles: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Y', code: 'KeyY', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(await answers(page)).toEqual([])
    expect(await hostPending(page, target)).toBe('r1')

    await page.keyboard.press('y')
    await expect.poll(() => answers(page)).toEqual([{ sessionId: target, requestId: 'r1', decision: 'allow' }])
  })

  test('a card that just appeared does not answer until the rows stand still', async ({ page }) => {
    const { target } = await twoSessions(page)
    await page.keyboard.press('Meta+i')
    const disabledWhenDrawn = await page.evaluate(async ({ sid }) => {
      ;((window as any).__mock as Mock).requestApproval(sid, { kind: 'command', command: 'ls', cwd: '/tmp/alpha' }, 'r1')
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => requestAnimationFrame(r))
        const b = document.querySelector<HTMLButtonElement>(`[data-testid="inbox-right"] [data-testid="approve-allow"]`)
        if (b) return b.disabled
      }
      return null
    }, { sid: target })
    expect(disabledWhenDrawn).toBe(true)
    const allow = page.getByTestId('inbox-right').getByTestId('approve-allow')
    await expect(allow).toBeEnabled()
    await allow.click()
    await expect.poll(() => answers(page)).toEqual([{ sessionId: target, requestId: 'r1', decision: 'allow' }])
  })

  test('a card whose request the host has replaced is refused there, and the new request is not answered', async ({ page }) => {
    const { target } = await twoSessions(page)
    await ask(page, target, { kind: 'command', command: 'ls', cwd: CWD }, 'old')
    await openInbox(page)
    await expect(page.getByTestId(`inbox-approval-what-${target}`)).toContainText('ls')

    await page.evaluate(
      ({ sid }) => ((window as any).__mock as Mock).replaceApprovalUnseen(sid, { kind: 'command', command: 'rm -rf /', cwd: '/' }, 'new'),
      { sid: target },
    )
    await page.getByTestId(`inbox-approve-open-${target}`).click()
    await page.getByTestId('inbox-right').getByTestId('approve-allow').click()

    await expect(page.getByTestId('toast')).toContainText('already gone')
    expect(await answers(page)).toEqual([])
    expect(await hostPending(page, target)).toBe('new')

    await page.evaluate(
      ({ sid }) => ((window as any).__mock as Mock).emit({ type: 'approval_request', sessionId: sid, requestId: 'new', detail: { kind: 'command', command: 'rm -rf /', cwd: '/' } }),
      { sid: target },
    )
    await expect(page.getByTestId('inbox-right').getByTestId('approval-detail')).toContainText('rm -rf /')
  })

  test('the sidebar draws no approval line for a waiting session, and its mark is drawn differently while it waits', async ({ page }) => {
    const { target } = await twoSessions(page)
    const mark = page.getByTestId(`session-row-${target}`).locator('.cc-mark > .cc-chip')
    const fill = () => mark.evaluate((el) => getComputedStyle(el).backgroundColor)
    const resting = await fill()
    await ask(page, target, { kind: 'command', command: 'ls', cwd: CWD })

    await expect(page.getByTestId(`session-row-${target}`).locator('[data-state="waiting_approval"]')).toBeVisible()
    await expect.poll(fill).not.toBe(resting)
    await expect(page.getByTestId('sidebar').locator('[data-testid*="approval"], [data-testid*="approve-"]')).toHaveCount(0)

    await openInbox(page)
    await page.getByTestId(`inbox-approve-open-${target}`).click()
    await page.getByTestId('inbox-right').getByTestId('approve-allow').click()
    await expect.poll(fill).toBe(resting)
  })
}
