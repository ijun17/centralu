import { expect, test, type Locator, type Page } from '@playwright/test'
import { emitEvent, newSession, nextFrames, QUESTIONS, setup } from './fixtures/control.js'
import { openFolds } from './fixtures/folds.js'

type Row = Record<string, unknown>
const user = (seq: number, text = 'question'): Row => ({ kind: 'user', seq, storedSeq: seq, text })
const said = (seq: number, text = 'An answer.'): Row => ({ kind: 'assistant', seq, storedSeq: seq, text })
const thought = (seq: number, text = 'Thinking it through'): Row => ({ kind: 'reasoning', seq, storedSeq: seq, text })
const tool = (seq: number, over: Row = {}): Row => ({ kind: 'tool', seq, storedSeq: seq, tool: 'Bash', title: `step ${seq}`, callId: `c${seq}`, result: 'ok', ok: true, ...over })

const rest = (stream: Locator) =>
  stream.evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        const state = () => `${el.scrollTop}/${el.scrollHeight}/${el.querySelector('[data-sized-rows]')?.getAttribute('data-sized-rows')}`
        let last = state()
        let still = 0
        const frame = () => {
          const now = state()
          still = now === last ? still + 1 : 0
          last = now
          if (still >= 10) resolve()
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }),
  )

async function seed(page: Page, sid: string, items: Row[]) {
  await page.evaluate(
    ({ s, rows }) => {
      const store = (window as any).__store
      store.setState({ chat: { ...store.getState().chat, [s]: rows } })
    },
    { s: sid, rows: items },
  )
}

test('a run between two bubbles is one line that opens in place and folds again', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seed(page, sid, [user(1), said(2, 'Reading first.'), thought(3), tool(4), tool(5), said(6, 'Done.')])

  const line = page.getByTestId('fold-line')
  await expect(line).toHaveCount(1)
  await expect(line).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('fold-summary')).toHaveText('1 thought · 2 tools')
  await expect(page.getByTestId('msg-assistant')).toHaveCount(2)
  await expect(page.getByTestId('tool-card')).toHaveCount(0)
  await expect(page.getByTestId('msg-reasoning')).toHaveCount(0)

  await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('tool-card')).toHaveCount(2)
  await expect(page.getByTestId('msg-reasoning')).toContainText('Thinking it through')

  await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('tool-card')).toHaveCount(0)
  await expect(page.getByTestId('msg-reasoning')).toHaveCount(0)
})

test('a run\'s line is a larger press area than its words', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seed(page, sid, [user(1), said(2, 'Reading first.'), thought(3), tool(4), tool(5), said(6, 'Done.'), user(7, 'again'), said(8, 'Alone.')])
  await expect(page.getByTestId('fold-line')).toHaveCount(1)
  await rest(page.getByTestId('chat-stream'))

  const m = await page.evaluate(() => {
    const top = (e: Element) => e.getBoundingClientRect().top
    const bottom = (e: Element) => e.getBoundingClientRect().bottom
    const words = document.querySelector('[data-testid="fold-summary"]')!
    const line = document.querySelector('[data-testid="fold-line"]')!
    return {
      press: bottom(line) - top(line),
      words: bottom(words) - top(words),
    }
  })
  expect(m.press).toBeGreaterThanOrEqual(m.words + 8 - 0.5)
})

test('a marker, an image and an app view stay on the page and split the run, and an answered approval is in it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await page.evaluate((s) => {
    const store = (window as any).__store
    store.setState({
      inlineViews: {
        ...store.getState().inlineViews,
        [s]: { c7: { callId: 'c7', appId: 'viewer', projectId: null, tool: 'viewer', state: 'parked', instanceId: null, kept: false, liveAt: 1 } },
      },
    })
  }, sid)
  await seed(page, sid, [
    user(1),
    tool(2),
    { kind: 'approval', seq: 3, storedSeq: 3, requestId: 'r1', summary: 'Bash: rm -rf build', decision: 'deny' },
    tool(4),
    { kind: 'mark', seq: 5, storedSeq: 5, text: 'The turn failed: usage limit', mark: 'failed' },
    thought(6),
    { kind: 'image', seq: 7, storedSeq: 7, mime: 'image/png', data: '', note: 'the file is gone' },
    tool(8, { callId: 'c7', title: 'viewer call' }),
    tool(9),
    said(10),
  ])

  await expect(page.getByTestId('fold-line')).toHaveCount(3)
  await expect(page.getByTestId('fold-summary').first()).toHaveText('2 tools · 1 approval')
  await expect(page.getByTestId('msg-approval-log')).toHaveCount(0)
  await expect(page.getByTestId('msg-mark')).toContainText('usage limit')
  await expect(page.getByTestId('msg-image-missing')).toBeVisible()
  await expect(page.getByTestId('tool-card')).toHaveCount(1)
  await expect(page.getByTestId('tool-card')).toHaveAttribute('data-call', 'c7')
  await expect(page.getByTestId('msg-reasoning')).toHaveCount(0)

  await page.getByTestId('fold-line').first().click()
  await expect(page.getByTestId('msg-approval-log')).toHaveText('Denied · Bash: rm -rf build')
})

test('an approval answered while its turn runs joins the line of the run, which keeps the state and stays open (#3427)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'run it')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, { type: 'tool_call', callId: 'b1', summary: { tool: 'Bash', title: 'git push', paths: [] } })
  await emitEvent(page, 0, { type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'git push', cwd: '/tmp/alpha' } })
  await emitEvent(page, 0, { type: 'state_change', state: 'waiting_approval' })
  await expect(page.getByTestId('fold-summary')).toHaveText('1 tool')

  await emitEvent(page, 0, { type: 'approval_resolved', requestId: 'r1', decision: 'allow' })
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await expect(page.getByTestId('fold-line')).toHaveCount(1)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 tool · 1 approval')
  await expect(page.getByTestId('turn-label')).toHaveText('Bash')

  await page.getByTestId('fold-line').click()
  await expect(page.getByTestId('msg-approval-log')).toHaveText('Allowed · git push')
  await emitEvent(page, 0, { type: 'tool_result', callId: 'b1', ok: true, summary: '' })
  await emitEvent(page, 0, { type: 'tool_call', callId: 'b2', summary: { tool: 'Read', title: 'Read: a.ts', paths: [] } })
  await expect(page.getByTestId('fold-summary')).toHaveText('2 tools · 1 approval')
  await expect(page.getByTestId('fold-line')).toHaveAttribute('data-fold-open', 'true')
})

test('a question waiting on the person is on the page, not in the run before it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seed(page, sid, [user(1), tool(2), tool(3)])
  await emitEvent(page, 0, { type: 'question_request', requestId: 'q1', questions: [QUESTIONS[0]] })

  await expect(page.getByTestId('fold-line')).toHaveCount(1)
  await expect(page.getByTestId('tool-card')).toHaveCount(0)
  await expect(page.getByTestId('question-card').getByText('What should we have for lunch?')).toBeVisible()
})

test("a live run's line stays one line and keeps the time whole, whatever it says, at every width and text size (#3256)", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha', 'run it')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, { type: 'reasoning_delta', text: 'Thinking it through' })
  await page.evaluate((sessionId) => {
    for (let i = 0; i < 12; i++) {
      ;(window as any).__mock.emit({ type: 'tool_call', sessionId, callId: `a${i}`, summary: { tool: 'Read', title: `step ${i}`, paths: [] } })
      ;(window as any).__mock.emit({ type: 'tool_result', sessionId, callId: `a${i}`, ok: i > 0, summary: '' })
    }
  }, sid)
  await expect(page.getByTestId('fold-summary')).toHaveText('1 thought · 12 tools')
  await expect(page.getByTestId('fold-failed')).toHaveText('1 failed')
  const wrong: string[] = []
  for (const [width, textSize] of [[290, 1], [338, 1], [480, 1], [626, 1], [365, 1.25], [270, 1.25]] as const) {
    await page.setViewportSize({ width, height: 800 })
    await page.evaluate((size) => (window as any).__store.getState().setPrefs({ textSize: size }), textSize)
    const seen = await page.evaluate(async (id) => {
      const { __store: store, __mock: mock } = window as any
      const part = (name: string) => document.querySelector<HTMLElement>(`[data-testid="${name}"]`)!
      const row = part('turn-state').closest<HTMLElement>('[data-index]')!
      const heights = new Set<number>()
      let outside = 0
      for (const activity of ['reviewing', 'compacting', null])
        for (const seconds of [1, 59, 121]) {
          mock.emit({ type: 'activity', sessionId: id, activity })
          store.setState((s: any) => ({ workingSince: { ...s.workingSince, [id]: Date.now() - seconds * 1000 } }))
          for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r))
          heights.add(row.offsetHeight)
          const right = (document.querySelector('[data-testid="turn-elapsed"]') ?? part('turn-label')).getBoundingClientRect().right
          outside = Math.max(outside, right - row.getBoundingClientRect().right, part('fold-failed').getBoundingClientRect().right - part('turn-state').getBoundingClientRect().left)
        }
      return { heights: [...heights], outside, summary: part('fold-summary').offsetWidth }
    }, sid)
    if (seen.heights.length > 1 || seen.outside > 0 || (textSize === 1 && seen.summary < 20)) wrong.push(`${width} px at ${textSize}: ${JSON.stringify(seen)}`)
  }
  expect(wrong).toEqual([])
  await page.getByTestId('fold-line').click()
  await expect(page.getByTestId('fold-line')).toHaveAttribute('data-fold-open', 'true')
})

test("a live run's line names the tool it is on, never its command or path, and marks a failed call", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'run it')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, { type: 'tool_call', callId: 'b1', summary: { tool: 'Bash', title: 'npm run build', paths: [] } })

  const line = page.getByTestId('fold-line')
  await expect(line).toHaveCount(1)
  await expect(page.getByTestId('turn-label')).toHaveText('Bash')
  await expect(page.getByTestId('fold-failed')).toHaveCount(0)

  await emitEvent(page, 0, { type: 'tool_result', callId: 'b1', ok: false, summary: 'exit 1' })
  await emitEvent(page, 0, { type: 'tool_call', callId: 'b2', summary: { tool: 'Read', title: 'Read: a.ts', paths: [] } })
  await expect(page.getByTestId('turn-label')).toHaveText('Read')
  await expect(page.getByTestId('fold-failed')).toHaveText('1 failed')
  await expect(page.getByTestId('tool-card')).toHaveCount(0)

  await emitEvent(page, 0, { type: 'tool_result', callId: 'b2', ok: true, summary: '' })
  await expect(page.getByTestId('turn-label')).toHaveText('Waiting for response')

  await emitEvent(page, 0, { type: 'turn_complete' })
  await expect(page.getByTestId('turn-label')).toHaveCount(0)
  await expect(page.getByTestId('fold-failed')).toHaveText('1 failed')
})

test('a search hit inside a folded run opens it, and closing it again is allowed', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seed(page, sid, [user(1), said(2), tool(3), tool(4, { title: 'the needle' }), said(5)])
  await expect(page.getByTestId('tool-card')).toHaveCount(0)

  await page.evaluate((s) => (window as any).__store.getState().openSearchHit(s, 4), sid)
  await expect(page.getByTestId('tool-card')).toHaveCount(2)
  await expect(page.locator('[data-search-hit="true"]').getByTestId('tool-card-title')).toHaveText('the needle')

  await page.getByTestId('fold-line').click()
  await expect(page.getByTestId('tool-card')).toHaveCount(0)
})

test('a card a search hit opens shows its input too (#1129)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await page.evaluate(() => ((window as any).__mock.messages.toolInput = async () => ({ input: '{"query":"the needle"}' })))
  await seed(page, sid, [user(1), said(2), tool(3), tool(4, { tool: 'mcp__docs__find', title: 'mcp__docs__find' }), said(5)])
  await page.evaluate((s) => (window as any).__store.getState().openSearchHit(s, 4), sid)
  await expect(page.locator('[data-search-hit="true"]').getByTestId('tool-card-input')).toContainText('the needle')
})

test('an opened run stays open when the list detaches it on a scroll away and back, and when the session is left', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  const rows: Row[] = [user(1), said(2, 'Opening words.'), thought(3, 'Early thought'), tool(4, { title: 'early tool' })]
  for (let i = 0; i < 40; i++) rows.push(said(10 + i * 2, `line ${i} `.repeat(60)), tool(11 + i * 2))
  await seed(page, sid, rows)
  const stream = page.getByTestId('chat-stream')
  await rest(stream)
  await stream.evaluate((el) => (el.scrollTop = 0))
  const first = page.locator('[data-testid=fold-line][data-fold-at="2"]')
  await expect(first).toContainText('1 thought · 1 tool')
  await first.click()
  await expect(page.getByText('Early thought')).toBeVisible()

  await stream.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await expect(page.getByText('Early thought')).toHaveCount(0)
  await stream.evaluate((el) => (el.scrollTop = 0))
  await expect(page.getByText('Early thought')).toBeVisible()
  await expect(first).toHaveAttribute('aria-expanded', 'true')

  await newSession(page, 'alpha', 'second')
  await page.evaluate((s) => (window as any).__store.getState().focusSession(s), sid)
  await seed(page, sid, rows)
  await stream.evaluate((el) => (el.scrollTop = 0))
  await expect(first).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByText('Early thought')).toBeVisible()
})

test('opening a run keeps the line where it was under the pointer', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  const rows: Row[] = [user(1)]
  for (let i = 0; i < 12; i++) rows.push(said(10 + i * 4, `line ${i} `.repeat(30)), thought(11 + i * 4), tool(12 + i * 4), tool(13 + i * 4))
  await seed(page, sid, rows)
  const stream = page.getByTestId('chat-stream')
  await rest(stream)
  await stream.evaluate((el) => (el.scrollTop = el.scrollHeight / 2))
  await rest(stream)
  await expect(page.getByTestId('fold-line').first()).toBeVisible()
  const at = await page.getByTestId('fold-line').first().getAttribute('data-fold-at')
  const line = page.locator('[data-testid=fold-line][data-fold-at="' + at + '"]')
  await line.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await rest(stream)
  const before = (await line.boundingBox())!.y
  await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(async () => Math.round((await line.boundingBox())!.y - before)).toBe(0)
})

test('opening the run at the end of a conversation does not pull the view down after it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  const rows: Row[] = [user(1)]
  for (let i = 0; i < 10; i++) rows.push(said(10 + i, `line ${i} `.repeat(30)))
  rows.push(thought(30), tool(31), tool(32), tool(33))
  await seed(page, sid, rows)
  const line = page.locator('[data-testid=fold-line][data-fold-at="11"]')
  await expect(line).toBeVisible()
  const before = (await line.boundingBox())!.y
  await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('tool-card')).not.toHaveCount(0)
  await expect.poll(async () => Math.round((await line.boundingBox())!.y - before)).toBe(0)
})

test('a press while the rows still fade out opens the run again, it never waits', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seed(page, sid, [user(1), said(2), thought(3), tool(4), said(5)])
  const line = page.getByTestId('fold-line')
  await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await line.click()
  await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await page.waitForTimeout(400)
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('tool-card')).toHaveCount(1)
})

test('a reply that goes on after a run is closed, in a conversation shorter than the screen, is followed to its end', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'look into it')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, { type: 'reasoning_delta', text: 'Checking the edge case' })
  await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: 'It starts here.' })
  await openFolds(page)
  await expect(page.getByTestId('msg-reasoning')).toBeVisible()
  await page.getByTestId('fold-line').click()
  await expect(page.getByTestId('msg-reasoning')).toHaveCount(0)
  for (let i = 0; i < 40; i++) {
    await emitEvent(page, 0, { type: 'message_delta', role: 'assistant', text: `\n\nLine ${i}` })
    await nextFrames(page)
  }
  await expect(page.getByText('Line 39', { exact: true })).toBeInViewport()
})
