import { expect, test, type Locator, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

const AGENT = { id: 'a202e1fd007fa1e73', kind: 'agent', description: 'Measure the sleep probe', parentCallId: 'toolu_agent', stopsWithTurn: true, stoppable: true }
const SHELL = { id: 'bzztskv5d', kind: 'shell', description: 'sleep 191; echo bg-shell-done', parentCallId: 'toolu_shell', stopsWithTurn: false, stoppable: true }
const WATCH = { id: 'w1', kind: 'mcp', description: 'Watch the logs', ambient: true, stoppable: true }

const LONG = {
  id: 'a9c1long',
  kind: 'agent',
  description: 'Fix new-UI-old-host crash and white first launch window on the packaged macOS add-on',
  stopsWithTurn: true,
  stoppable: true,
}

async function expectInWindow(page: Page, el: Locator) {
  const box = (await el.boundingBox())!
  const win = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(win.width)
  expect(box.y + box.height).toBeLessThanOrEqual(win.height)
}

async function expectTakesPointer(el: Locator) {
  const misses = await el.evaluate((node) => {
    const r = node.getBoundingClientRect()
    const points: [number, number][] = [
      [r.left + 2, r.top + 2],
      [r.right - 2, r.top + 2],
      [r.left + 2, r.bottom - 2],
      [r.right - 2, r.bottom - 2],
      [(r.left + r.right) / 2, (r.top + r.bottom) / 2],
    ]
    return points.filter(([x, y]) => !node.contains(document.elementFromPoint(x, y))).map(([x, y]) => `${Math.round(x)},${Math.round(y)}`)
  })
  expect(misses, 'points of the element that a click would not reach').toEqual([])
}

async function expectListUsable(page: Page) {
  const list = page.getByTestId('background-list')
  await expect(list).toBeVisible()
  await expectInWindow(page, list)
  const stop = page.getByTestId(`background-stop-${LONG.id}`)
  await expectInWindow(page, stop)
  await expectTakesPointer(stop)
  await expectTakesPointer(page.getByTestId(`background-status-${LONG.id}`))
  const title = page.getByTestId(`background-title-${LONG.id}`)
  await expect(title).toHaveAttribute('title', LONG.description)
  expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
}

async function emit(page: Page, sessionId: string, event: Record<string, unknown>) {
  await page.evaluate(([sid, e]) => (window as any).__mock.emit({ ...(e as object), sessionId: sid }), [sessionId, event] as const)
}

async function start(page: Page): Promise<string> {
  await setup(page, ['/tmp/alpha'])
  const id = await newSession(page, 'alpha')
  await emit(page, id, { type: 'state_change', state: 'working' })
  await emit(page, id, { type: 'tool_call', callId: AGENT.parentCallId, summary: { tool: 'Agent', title: AGENT.description, paths: [] } })
  await emit(page, id, { type: 'subagent_event', parentCallId: AGENT.parentCallId, step: { type: 'message_delta', sessionId: id, role: 'assistant', text: 'Sleeping for the probe.' } })
  await emit(page, id, { type: 'background_tasks', live: [AGENT, SHELL, WATCH] })
  return id
}

export function backgroundTasksTests(): void {
  test.describe('background tasks (#290)', () => {
    test('the header counts the running tasks, ambient ones excluded, and the sidebar row carries a dot on its tool mark and the same count in its label', async ({ page }) => {
      const id = await start(page)
      const badge = page.getByTestId('background-badge')
      await expect(badge).toHaveAttribute('data-count', '2')
      await expect(badge).toHaveText('2')
      await expect(badge).toHaveAttribute('aria-label', '2 background')
      await expect(badge.getByTestId('background-running-dot')).toHaveCount(0)
      const dot = page.getByTestId(`background-mark-${id}`)
      await expect(dot).toBeVisible()
      await expect(dot).toHaveText('')
      const mark = page.getByTestId(`session-row-${id}`).getByTestId('tool-mark-claude')
      await expect(mark).toHaveAttribute('aria-label', `Claude Code · Working · 2 background tasks running (keeps the session awake)
· ${AGENT.description}
· ${SHELL.description}`)
      await expect(page.getByTestId(`session-row-${id}`)).not.toContainText(/\bbg\b/)
    })

    test('the dot takes no room: the mark and the row keep their size, and it stands on the mark corner, faint, and fades out', async ({ page }) => {
      const id = await start(page)
      const row = page.getByTestId(`session-row-${id}`)
      const mark = row.getByTestId('tool-mark-claude')
      const dot = page.getByTestId(`background-mark-${id}`)
      await expect(dot).toBeVisible()
      const withDot = { row: (await row.boundingBox())!, mark: (await mark.boundingBox())!, dot: (await dot.boundingBox())! }
      expect(withDot.mark.width).toBe(17)
      expect(withDot.mark.height).toBe(17)
      expect(Math.round(withDot.dot.width)).toBe(5)
      expect(Math.abs(withDot.dot.x + withDot.dot.width / 2 - (withDot.mark.x + withDot.mark.width))).toBeLessThanOrEqual(3)
      expect(Math.abs(withDot.dot.y + withDot.dot.height / 2 - (withDot.mark.y + withDot.mark.height))).toBeLessThanOrEqual(3)
      const look = await dot.evaluate((el) => {
        const probe = document.createElement('span')
        const read = (token: string) => {
          probe.style.color = `var(${token})`
          document.body.append(probe)
          const c = getComputedStyle(probe).color
          probe.remove()
          return c
        }
        return { bg: getComputedStyle(el).backgroundColor, faint: read('--color-ink-faint'), shadow: getComputedStyle(el).boxShadow, side: read('--color-surface-side') }
      })
      expect(look.bg).toBe(look.faint)
      expect(look.shadow).toContain(look.side)
      await page.evaluate((sid) => (window as any).__mock.emit({ type: 'background_tasks', sessionId: sid, live: [] }), id)
      await expect(dot).toHaveAttribute('data-leaving', 'true')
      await expect(dot).toHaveCount(0)
      const without = { row: (await row.boundingBox())!, mark: (await mark.boundingBox())! }
      expect(without.row.height).toBe(withDot.row.height)
      expect(without.mark.x).toBe(withDot.mark.x)
      expect(without.mark.y).toBe(withDot.mark.y)
    })

    test('the list names each task, what Stop on the turn does to it, and stops one on its own', async ({ page }) => {
      const id = await start(page)
      await page.getByTestId('background-badge').click()
      const list = page.getByTestId('background-list')
      await expect(list).toBeVisible()
      await expect(list.getByTestId(`background-task-${AGENT.id}`)).toContainText(AGENT.description)
      await expect(page.getByTestId(`background-note-${AGENT.id}`)).toHaveText(' · stops with the turn')
      await expect(page.getByTestId(`background-note-${SHELL.id}`)).toHaveText(' · survives Stop')
      await expect(page.getByTestId(`background-status-${WATCH.id}`)).toHaveText('ambient')

      await page.getByTestId(`background-stop-${SHELL.id}`).click()
      await expect.poll(() => page.evaluate(() => (window as any).__mock.stoppedTasks)).toEqual([SHELL.id])
      await expect(page.getByTestId(`background-task-${SHELL.id}`)).toHaveAttribute('data-status', 'stopped')
      await expect(page.getByTestId(`background-stop-${SHELL.id}`)).toHaveCount(0)
      await expect(page.getByTestId('background-badge')).toHaveAttribute('data-count', '1')
      await expect(page.getByTestId(`background-mark-${id}`)).toBeVisible()
      await expect(page.getByTestId(`session-row-${id}`).getByTestId('tool-mark-claude')).toHaveAttribute('aria-label', /1 background task running \(keeps/)

      await page.getByRole('dialog', { name: 'Background tasks' }).getByRole('button').first().focus()
      await page.keyboard.press('Escape')
      await expect(list).toHaveCount(0)
      await expect(page.getByTestId('background-badge')).toBeFocused()
    })

    test('Stop on the turn says which tasks it stops and which keep running, and the stopped agent stays listed with its steps', async ({ page }) => {
      const id = await start(page)
      await expect.poll(() => page.evaluate((sid) => (window as any).__store.getState().sessions[sid]?.state, id)).toBe('working')
      await expect(page.getByTestId('interrupt-background-note')).toHaveText('Also stops 1 background task · 1 background task keeps running')

      await page.getByTestId('activity-interrupt').click()
      await expect.poll(() => page.evaluate(() => (window as any).__mock.interrupts.length)).toBe(1)
      await expect(page.getByTestId('background-badge')).toHaveAttribute('data-count', '1')
      await page.getByTestId('background-badge').click()
      await expect(page.getByTestId(`background-task-${AGENT.id}`)).toHaveAttribute('data-status', 'stopped')
      await expect(page.getByTestId(`background-task-${SHELL.id}`)).toHaveAttribute('data-status', 'running')

      const steps = page.getByTestId(`background-steps-${AGENT.id}`)
      await steps.getByTestId('subagent-steps-toggle').click()
      await expect(steps.getByTestId('subagent-steps-list')).toContainText('Sleeping for the probe.')

      await page.getByTestId('background-clear').click()
      await expect(page.getByTestId(`background-task-${AGENT.id}`)).toHaveCount(0)
      await expect(page.getByTestId(`background-task-${SHELL.id}`)).toBeVisible()
    })

    test('with only ended tasks left the header has no badge (owner, 2026-11-12: it shows only while work runs)', async ({ page }) => {
      const id = await start(page)
      await emit(page, id, {
        type: 'background_tasks',
        live: [WATCH],
        ended: [
          { ...AGENT, status: 'failed', summary: 'API Error: 529 overloaded' },
          { ...SHELL, status: 'stopped' },
        ],
      })
      await expect(page.getByTestId('background-badge')).toHaveCount(0)
      await expect(page.getByTestId(`background-mark-${id}`)).toHaveCount(0)
    })

    test('in a narrow grid panel the list stays inside the window, the title truncates, and Stop is whole and takes the click', async ({ page }) => {
      await page.setViewportSize({ width: 1100, height: 760 })
      await setup(page, ['/tmp/alpha'])
      const ids = [await newSession(page, 'alpha'), await newSession(page, 'alpha'), await newSession(page, 'alpha')]
      for (const id of ids.slice(1)) await emit(page, id, { type: 'background_tasks', live: [LONG] })
      await page.evaluate((l: string[]) => (window as any).__store.getState().setGridPanels(l.map((sessionId) => ({ kind: 'session', sessionId }))), ids)
      await page.getByTestId('grid-button').click()

      const list = page.getByTestId('background-list')
      for (const id of [ids[2]!, ids[1]!]) {
        await page.getByTestId(`grid-panel-${id}`).getByTestId('background-badge').click()
        await expectListUsable(page)
        await page.getByTestId(`background-title-${LONG.id}`).click()
        await expect(list).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(list).toHaveCount(0)
      }

      await page.evaluate(() => (window as any).__store.setState((s: any) => ({ prefs: { ...s.prefs, textSize: 1.25 } })))
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--text-zoom').trim())).toBe('1.25')
      const badge = page.getByTestId(`grid-panel-${ids[1]}`).getByTestId('background-badge')
      await badge.click()
      await expectListUsable(page)
      const under = (await badge.boundingBox())!.y + (await badge.boundingBox())!.height
      const gap = async () => (await list.boundingBox())!.y - under
      await expect.poll(gap).toBeGreaterThanOrEqual(0)
      expect(await gap()).toBeLessThanOrEqual(8)
      await page.keyboard.press('Escape')
      await page.evaluate(() => (window as any).__store.setState((s: any) => ({ prefs: { ...s.prefs, textSize: 1 } })))

      await page.setViewportSize({ width: 900, height: 760 })
      await page.getByTestId(`session-row-${ids[1]}`).click()
      await page.getByTestId('background-badge').click()
      await expectListUsable(page)

      await page.getByTestId(`background-stop-${LONG.id}`).click()
      await expect.poll(() => page.evaluate(() => (window as any).__mock.stoppedTasks)).toEqual([LONG.id])
      await page.getByTestId('session-name').click()
      await expect(list).toHaveCount(0)
    })

    test('in a narrow grid panel the working row keeps the dot, the label and the elapsed time whole, and the notice gives way', async ({ page }) => {
      await page.setViewportSize({ width: 1100, height: 760 })
      await setup(page, ['/tmp/alpha'])
      const ids = [await newSession(page, 'alpha'), await newSession(page, 'alpha'), await newSession(page, 'alpha')]
      const id = ids[2]!
      await emit(page, id, { type: 'state_change', state: 'working' })
      await emit(page, id, { type: 'tool_call', callId: AGENT.parentCallId, summary: { tool: 'Agent', title: AGENT.description, paths: [] } })
      await emit(page, id, { type: 'background_tasks', live: [AGENT, SHELL] })
      await expect.poll(() => page.evaluate((sid) => (window as any).__store.getState().sessions[sid]?.state, id)).toBe('working')
      await page.evaluate(([sid, all]) => {
        const store = (window as any).__store
        store.setState((s: any) => ({
          sessions: { ...s.sessions, [sid]: { ...s.sessions[sid], thinkingTokens: 50 } },
          workingSince: { ...s.workingSince, [sid]: Date.now() - 17_000 },
        }))
        store.getState().setGridPanels(all.map((sessionId) => ({ kind: 'session', sessionId })))
      }, [id, ids] as const)
      await page.getByTestId('grid-button').click()

      const row = page.getByTestId(`grid-panel-${id}`).getByTestId('activity-row')
      const label = row.getByTestId('activity-label')
      await expect(label).toHaveText('Thinking · ~50 tokens')
      await expect(row.getByTestId('activity-elapsed')).toHaveText(/^\d+s$/)
      for (const [name, el] of [
        ['label', label],
        ['elapsed time', row.getByTestId('activity-elapsed')],
      ] as const) {
        const lines = await el.evaluate((node) => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)))
        expect.soft(lines, `lines the ${name} takes`).toBe(1)
      }
      const dot = (await row.getByTestId('activity-dot').boundingBox())!
      expect.soft({ width: dot.width, height: dot.height }, "the activity dot's size").toEqual({ width: 6, height: 6 })

      const note = row.getByTestId('interrupt-background-note')
      const full = 'Also stops 1 background task · 1 background task keeps running'
      await expect(note).toHaveText(full)
      await expect(note).toHaveAttribute('title', full)
      expect(await note.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
      await expectTakesPointer(row.getByTestId('activity-interrupt'))
    })
  })
}
