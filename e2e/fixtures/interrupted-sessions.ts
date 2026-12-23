import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

type Mock = { emit(e: Record<string, unknown>): void }

const ECONNREFUSED = 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)'

async function emit(page: Page, events: Record<string, unknown>[]) {
  await page.evaluate((list) => {
    const m = (window as any).__mock as Mock
    for (const e of list) m.emit(e)
  }, events)
}

const networkFailure = (sid: string) => [
  { type: 'state_change', sessionId: sid, state: 'working' },
  { type: 'message_delta', sessionId: sid, role: 'assistant', text: 'waiting on pnpm verify' },
  { type: 'interruption', sessionId: sid, interruption: { reason: 'network', at: Date.now(), detail: ECONNREFUSED } },
  { type: 'error', sessionId: sid, error: { code: 'internal', message: ECONNREFUSED, retryable: true } },
]

const item = (page: Page, id: string) => page.getByTestId(`mail-waiting-${id}`)
const mark = (page: Page, id: string) => page.getByTestId(`session-row-${id}`).locator('[data-testid^="tool-mark-"][data-state]')

async function openInbox(page: Page) {
  await page.getByTestId('counter').click()
  await expect(page.getByTestId('inbox')).toBeVisible()
}

export function interruptedSessionTests() {
  test('2026-10-15: a turn the network ended says so in the inbox and on the mark, and Continue sends one message', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const child = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await emit(page, networkFailure(child))

    await expect(mark(page, child)).toHaveAttribute('data-interruption', 'network')
    await openInbox(page)
    await expect(item(page, child)).toContainText('stopped: the network was lost')
    await page.getByTestId(`inbox-continue-${child}`).click()

    await expect
      .poll(() =>
        page.evaluate(
          (sid) => (((window as any).__mock.heldMessages.get(sid) ?? []) as { role: string; payload: { text?: string } }[]).filter((m) => m.role === 'user').map((m) => m.payload.text),
          child,
        ),
      )
      .toEqual(['Continue where you stopped. Check what already happened before repeating a step.'])
    await expect(item(page, child)).toHaveCount(0)
    await expect(mark(page, child)).not.toHaveAttribute('data-interruption', /.+/)
  })

  test('the conversation says why above the composer, and its Continue goes on', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    await emit(page, networkFailure(s))
    const note = page.getByTestId('stop-note')
    await expect(note).toHaveText(/^Stopped: network/)
    await expect(note).not.toContainText('ECONNREFUSED')

    await page.getByTestId('stop-note-continue').click()
    await expect(note).toHaveCount(0)
  })

  test('a session a quit stopped is listed while its line is unread, with Continue and Done; Done keeps the mark', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await emit(page, [
      { type: 'notice', sessionId: s, level: 'warning', from: 'Centralu', label: 'stopped', text: 'Centralu quit or restarted while this turn was running, so it stopped before it finished.' },
      { type: 'interruption', sessionId: s, interruption: { reason: 'quit', at: Date.now() } },
    ])

    await openInbox(page)
    await expect(item(page, s)).toContainText('stopped because Centralu quit or restarted')
    await expect(page.getByTestId(`inbox-continue-${s}`)).toBeVisible()
    await page.getByTestId(`inbox-done-${s}`).click()
    await expect(item(page, s)).toHaveCount(0)
    await expect(mark(page, s)).toHaveAttribute('data-interruption', 'quit')
  })

  test('a usage limit that stopped the turn is listed the same way while it rests limited, with Continue and Done (#2360)', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await emit(page, [
      { type: 'state_change', sessionId: s, state: 'working' },
      { type: 'message_delta', sessionId: s, role: 'assistant', text: 'Working on it.' },
      { type: 'limit_reached', sessionId: s },
      { type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now() } },
    ])
    await openInbox(page)
    await expect(item(page, s)).toContainText('stopped at its usage limit')
    await expect(page.getByTestId(`inbox-continue-${s}`)).toBeVisible()
    await page.getByTestId(`inbox-done-${s}`).click()
    await expect(item(page, s)).toHaveCount(0)
  })

  test("a session the computer's shutdown stopped says so in the inbox and above the composer, with the same Continue (#1397)", async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await emit(page, [
      { type: 'notice', sessionId: s, level: 'warning', from: 'Centralu', label: 'stopped', text: 'The computer shut down, restarted or signed out while this turn was running, so it stopped before it finished.' },
      { type: 'interruption', sessionId: s, interruption: { reason: 'shutdown', at: Date.now() } },
    ])

    await openInbox(page)
    await expect(item(page, s)).toContainText('stopped because the computer shut down, restarted or signed out')
    await expect(page.getByTestId(`inbox-continue-${s}`)).toBeVisible()
    await expect(mark(page, s)).toHaveAttribute('data-interruption', 'shutdown')
    await page.keyboard.press('Escape')
    await page.getByTestId(`session-row-${s}`).click()
    const note = page.getByTestId('stop-note')
    await expect(note).toContainText('Stopped: the computer shut down, restarted or signed out')
    await page.getByTestId('stop-note-continue').click()
    await expect(note).toHaveCount(0)
  })

  test('a tool reconnecting for too long is listed while it lasts, with nothing to continue', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    await newSession(page, 'alpha')
    await emit(page, [
      { type: 'state_change', sessionId: s, state: 'working' },
      { type: 'activity', sessionId: s, activity: 'retrying' },
      { type: 'interruption', sessionId: s, interruption: { reason: 'reconnecting', at: Date.now() - 6 * 60_000 } },
    ])
    await openInbox(page)
    await expect(item(page, s)).toContainText('has been retrying for more than 5 minutes')
    await expect(page.getByTestId(`inbox-continue-${s}`)).toHaveCount(0)

    await emit(page, [{ type: 'interruption', sessionId: s, interruption: null }])
    await expect(item(page, s)).toHaveCount(0)
  })

  test("a stop Centralu continues by itself shows the wait above the composer, with Continue now and Don't continue (#1415)", async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const other = await newSession(page, 'alpha')
    const s = await newSession(page, 'alpha')
    const at = new Date(2030, 0, 1, 1, 20).getTime()
    await emit(page, [{ type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now(), autoContinue: { at, tries: 0 } } }])
    const note = page.getByTestId('stop-note')
    const wait = note.getByTestId('auto-continue-wait')
    await expect(wait).toHaveText('Usage limit · continues at Jan 1, 2030, 01:20')
    await expect(note.getByTestId('auto-continue-now')).toBeVisible()
    await expect(note.getByTestId('auto-continue-stop')).toBeVisible()
    await expect(page.getByTestId('stop-note-continue')).toHaveCount(0)
    await expect(note).not.toContainText('Stopped: usage limit')
    const middles = await Promise.all(
      [wait, note.getByTestId('auto-continue-now'), note.getByTestId('auto-continue-stop')].map(async (l) => {
        const box = (await l.boundingBox())!
        return box.y + box.height / 2
      }),
    )
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(2)
    await expect(page.getByTestId('session-name').locator('xpath=..').getByTestId('auto-continue')).toHaveCount(0)

    await page.getByTestId('auto-continue-stop').click()
    await expect(page.getByTestId('auto-continue')).toHaveCount(0)
    await expect(note).toContainText('Stopped: usage limit')
    await expect(page.getByTestId('stop-note-continue')).toHaveText('Continue')

    await emit(page, [...networkFailure(other), { type: 'interruption', sessionId: other, interruption: { reason: 'network', at: Date.now(), autoContinue: { tries: 1 } } }])
    await openInbox(page)
    await expect(item(page, other)).toContainText('lost the network. It continues when the network is back')
    await expect(page.getByTestId(`inbox-continue-${other}`)).toHaveText('Continue now')

    await page.keyboard.press('Escape')
    await expect(page.getByTestId('inbox')).toBeHidden()
    await emit(page, [{ type: 'interruption', sessionId: s, interruption: { reason: 'network', at: Date.now(), autoContinue: { tries: 1 } } }])
    await expect(wait).toHaveText('Network lost · continues when the network is back')
    await expect(page.getByTestId('stop-note-continue')).toHaveCount(0)
    await page.getByTestId('auto-continue-now').click()
    await expect(note).toHaveCount(0)
    await expect(page.getByTestId('auto-continue')).toHaveCount(0)
  })

  test('one note above the composer says why the turn stopped, with only what applies, without the tool’s words again (#1415)', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    const note = page.getByTestId('stop-note')
    const buttons = () => note.getByRole('button').allTextContents()
    const codex = "You've hit your usage limit. Upgrade to Pro or try again at Nov 23rd, 2030 5:02 PM."
    const failWith = (message: string) => [
      { type: 'state_change', sessionId: s, state: 'working' },
      { type: 'error', sessionId: s, error: { code: 'internal', message, retryable: true } },
    ]

    await emit(page, [...failWith(codex), { type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now(), detail: codex, resetAt: new Date(2030, 10, 23, 17, 2).getTime() } }])
    await expect(note).toHaveCount(1)
    await expect(note.getByTestId('stop-note-words')).toHaveText('Stopped: usage limit · resets at Nov 23, 2030, 17:02')
    await expect.poll(buttons).toEqual(['Continue', 'Done'])
    await expect(note).not.toContainText('Upgrade to Pro')
    await page.getByTestId('stop-note-done').click()
    await expect.poll(buttons).toEqual(['Continue'])

    await emit(page, [...failWith('Invalid API key · Please run /login'), { type: 'interruption', sessionId: s, interruption: null }])
    await expect(note.getByTestId('stop-note-words')).toHaveText('Stopped: error')
    await expect.poll(buttons).toEqual(['Done'])
    await expect(note).not.toContainText('/login')
    await page.getByTestId('stop-note-done').click()
    await expect(note).toHaveCount(0)
  })

  test('a refused model: the line keeps the tool’s words, the note offers another model before Done (#2360)', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    const note = page.getByTestId('stop-note')
    const buttons = () => note.getByRole('button').allTextContents()
    const words = "Codex refused the model gpt-5.5: The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account."
    await emit(page, [
      { type: 'state_change', sessionId: s, state: 'working' },
      { type: 'error', sessionId: s, error: { code: 'internal', message: words, retryable: false, data: { reason: 'model_rejected', model: 'gpt-5.5' } } },
    ])
    await expect(page.locator('[data-testid="msg-mark"][data-mark="failed"]')).toHaveText(words)
    await expect(note.getByTestId('stop-note-words')).toHaveText('Stopped: error · pick another model')
    await expect.poll(buttons).toEqual(['Pick another model', 'Done'])
    await page.getByTestId('stop-note-pick-model').click()
    await expect(page.getByTestId('settings-menu')).toBeVisible()

    await page.keyboard.press('Escape')
    await emit(page, [
      { type: 'user_message', sessionId: s, seq: 50, text: 'try again' },
      { type: 'state_change', sessionId: s, state: 'working' },
      { type: 'error', sessionId: s, error: { code: 'internal', message: 'app-server exited (code 0)', retryable: true } },
    ])
    await expect(note.getByTestId('stop-note-words')).toHaveText('Stopped: error')
    await expect.poll(buttons).toEqual(['Done'])
  })

  test('a stop Centralu gave up continuing says so in the note and the inbox row, with Continue; the conversation has no line of it (#2360)', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    const limit = "You've hit your session limit · resets 5:02pm"
    await emit(page, [
      { type: 'state_change', sessionId: s, state: 'working' },
      { type: 'error', sessionId: s, error: { code: 'internal', message: limit, retryable: true } },
      { type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now(), detail: limit, resetAt: new Date(2030, 10, 23, 17, 2).getTime(), gaveUpAfter: 3 } },
    ])
    const note = page.getByTestId('stop-note')
    const said = 'Stopped: usage limit · resets at Nov 23, 2030, 17:02 · Centralu gave up after 3 tries'
    await expect(note.getByTestId('stop-note-words')).toHaveText(said)
    await expect.poll(() => note.getByRole('button').allTextContents()).toEqual(['Continue', 'Done'])
    await expect(page.getByTestId('chat-stream')).not.toContainText('Centralu gave up')
    await newSession(page, 'alpha')
    await openInbox(page)
    await expect(item(page, s)).toContainText('stopped at its usage limit, which resets at Nov 23, 2030, 17:02. Centralu gave up after 3 tries')
  })

  test('the wait above the composer reads whole at a narrow window and a large text size, both buttons in full (#1415)', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 720 })
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    await page.evaluate(() => (document.documentElement.style.fontSize = '24px'))
    const at = new Date(2030, 0, 1, 1, 20).getTime()
    for (const [interruption, words] of [
      [{ reason: 'limit', at: Date.now(), autoContinue: { at, tries: 0 } }, 'Usage limit · continues at Jan 1, 2030, 01:20'],
      [{ reason: 'network', at: Date.now(), autoContinue: { tries: 1 } }, 'Network lost · continues when the network is back'],
    ] as const) {
      await emit(page, [{ type: 'interruption', sessionId: s, interruption }])
      await expect(page.getByTestId('auto-continue-wait')).toHaveText(words)
      await expectWaitWhole(page)
    }
  })
}

async function expectWaitWhole(page: Page) {
  const wait = page.getByTestId('auto-continue-wait')
  await expect.poll(() => page.getByTestId('stop-note').evaluate((el) => el.getAnimations({ subtree: true }).every((x) => x.playState !== 'running'))).toBe(true)

  const words = await wait.evaluate((el) => {
    const note = el.closest('[data-testid="stop-note"]')!.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(el)
    const lines = [...range.getClientRects()]
    return {
      overflow: el.scrollWidth - el.clientWidth,
      inside: lines.length > 0 && lines.every((r) => r.left >= Math.max(0, note.left) && r.right <= note.right),
    }
  })
  expect(words).toEqual({ overflow: 0, inside: true })

  for (const id of ['auto-continue-now', 'auto-continue-stop']) {
    const button = page.getByTestId(id)
    const seen = await button.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const inside = r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight
      const corners = [
        [r.left + 2, r.top + 2],
        [r.right - 2, r.top + 2],
        [r.left + 2, r.bottom - 2],
        [r.right - 2, r.bottom - 2],
      ]
      const reached = corners.every(([x, y]) => {
        const hit = document.elementFromPoint(x!, y!)
        return !!hit && (hit === el || el.contains(hit))
      })
      const label = document.createRange()
      label.selectNodeContents(el)
      const lines = new Set([...label.getClientRects()].map((l) => Math.round(l.top))).size
      return { inside, reached, overflow: el.scrollWidth - el.clientWidth, lines }
    })
    expect(seen, id).toEqual({ inside: true, reached: true, overflow: 0, lines: 1 })
  }
}

export function limitBadgeTests() {
  test("the header's limit badge drops its reset while the note says a time, and keeps it when the note says none", async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    const at = new Date(2030, 0, 1, 1, 20)
    await emit(page, [
      { type: 'state_change', sessionId: s, state: 'working' },
      { type: 'limit_reached', sessionId: s, usedPercent: 100, resumeAt: at.toISOString() },
    ])
    const badge = page.getByTestId('limit-badge')
    await expect(badge).toHaveText('Limit 100% · resets Jan 1, 2030, 01:20')
    await emit(page, [{ type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now(), resetAt: at.getTime(), autoContinue: { at: at.getTime() + 60_000, tries: 0 } } }])
    await expect(page.getByTestId('auto-continue-wait')).toBeVisible()
    await expect(badge).toHaveText('Limit 100%')
    await page.getByTestId('auto-continue-stop').click()
    await expect(page.getByTestId('stop-note-words')).toHaveText('Stopped: usage limit · resets at Jan 1, 2030, 01:20')
    await expect(badge).toHaveText('Limit 100%')
    await emit(page, [{ type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now() } }])
    await expect(page.getByTestId('stop-note-words')).toHaveText('Stopped: usage limit')
    await expect(badge).toHaveText('Limit 100% · resets Jan 1, 2030, 01:20')
  })

  test('"Limit reached" with no percentage leaves the header while the note says the limit stop (#2360)', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const s = await newSession(page, 'alpha')
    const at = new Date(2030, 0, 1, 1, 20)
    await emit(page, [
      { type: 'state_change', sessionId: s, state: 'working' },
      { type: 'limit_reached', sessionId: s, resumeAt: at.toISOString() },
    ])
    const badge = page.getByTestId('limit-badge')
    await expect(badge).toHaveText('Limit reached · resets Jan 1, 2030, 01:20')
    await emit(page, [{ type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now(), resetAt: at.getTime() } }])
    await expect(page.getByTestId('stop-note-words')).toHaveText('Stopped: usage limit · resets at Jan 1, 2030, 01:20')
    await expect(badge).toHaveCount(0)
    await emit(page, [{ type: 'interruption', sessionId: s, interruption: { reason: 'limit', at: Date.now() } }])
    await expect(page.getByTestId('stop-note-words')).toHaveText('Stopped: usage limit')
    await expect(badge).toHaveText('Limit reached · resets Jan 1, 2030, 01:20')
  })
}
