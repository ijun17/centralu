import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'
import { openFolds } from './folds.js'

async function emit(page: Page, sessionId: string, event: Record<string, unknown>) {
  await page.evaluate(([sid, e]) => (window as any).__mock.emit({ ...(e as object), sessionId: sid }), [sessionId, event] as const)
}

export function centraluCallTests(): void {
  test.describe("Centralu's own tool calls (#730)", () => {
    test('a sessions start stands apart from an ordinary MCP call, and opens the child it started', async ({ page }) => {
      await setup(page, ['/tmp/consumer'])
      const parent = await newSession(page, 'consumer')
      const child = '5e7a91c4-2b3d-4f6e-8a9b-0c1d2e3f4a5b'
      await page.evaluate(
        ([c, p]) => {
          const projectId = (window as any).__store.getState().sessions[p].projectId
          ;(window as any).__mock.emit({
            type: 'session_created',
            sessionId: c,
            session: { id: c, projectId, tool: 'codex', externalId: null, name: 'Parser', autoNamed: false, state: 'working', createdAt: Date.now(), askedBy: p },
          })
        },
        [child, parent] as const,
      )
      await emit(page, parent, { type: 'state_change', state: 'working' })
      await emit(page, parent, {
        type: 'tool_call',
        callId: 'call-agent',
        summary: { tool: 'mcp__centralu__sessions', title: 'write the parser (codex, heavy)', paths: [], centralu: { tool: 'sessions', label: 'Started a session' } },
      })
      await emit(page, parent, {
        type: 'tool_result',
        callId: 'call-agent',
        ok: true,
        summary: 'Started "Parser" (5e7a91c4). Its report comes to you by mail; meanwhile do other work or end your turn.',
      })
      await emit(page, parent, {
        type: 'tool_call',
        callId: 'call-other',
        summary: { tool: 'mcp__browser__list_tabs', title: 'mcp__browser__list_tabs', paths: [] },
      })

      await openFolds(page)
      const cards = page.getByTestId('tool-card')
      await expect(cards).toHaveCount(2)
      const centralu = cards.nth(0)
      await expect(centralu).toHaveAttribute('data-centralu-call', 'centralu')
      await expect(centralu.getByTestId('centralu-call-mark')).toBeVisible()
      await expect(centralu.getByTestId('centralu-call-label')).toHaveText('Started a session')
      await expect(centralu.getByTestId('tool-card-title')).toHaveText('write the parser (codex, heavy)')
      const ordinary = cards.nth(1)
      await expect(ordinary).not.toHaveAttribute('data-centralu-call', /.*/)
      await expect(ordinary.getByTestId('centralu-call-mark')).toHaveCount(0)
      await expect(ordinary).toContainText('mcp__browser__list_tabs')

      const look = (el: Element) => {
        const st = getComputedStyle(el)
        return { width: st.borderTopWidth, edge: st.borderTopColor, tint: st.backgroundColor }
      }
      const mine = await centralu.evaluate(look)
      const theirs = await ordinary.evaluate(look)
      expect(mine.width).toBe('1px')
      expect(mine.edge).not.toBe(theirs.edge)
      expect(mine.tint).not.toBe(theirs.tint)
      expect(mine.edge).not.toBe('rgb(255, 255, 255)')

      await centralu.getByTestId('centralu-call-open').click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(child)
    })

    test('a mail send to a child says "Sent mail" with its words, and opens the child', async ({ page }) => {
      await setup(page, ['/tmp/consumer'])
      const child = await newSession(page, 'consumer')
      const parent = await newSession(page, 'consumer')
      await emit(page, parent, { type: 'state_change', state: 'working' })
      await emit(page, parent, {
        type: 'tool_call',
        callId: 'call-mail',
        summary: { tool: 'mcp__centralu__mail', title: 'and the linter …', paths: [], centralu: { tool: 'mail', label: 'Sent mail', sessionId: child } },
      })
      await openFolds(page)
      const card = page.getByTestId('tool-card').first()
      await expect(card.getByTestId('centralu-call-label')).toHaveText('Sent mail')
      await expect(card.getByTestId('tool-card-title')).toHaveText('and the linter …')
      await card.getByTestId('centralu-call-open').click()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(child)
    })

    test('a mini app call cuts long arguments in its row, and shows them whole once opened', async ({ page }) => {
      await setup(page, ['/tmp/consumer'])
      const id = await newSession(page, 'consumer')
      const args = `{"status":"Ready","words":"${'boundary '.repeat(14)}"}`
      await emit(page, id, { type: 'state_change', state: 'working' })
      await emit(page, id, {
        type: 'tool_call',
        callId: 'call-miniapp',
        summary: { tool: 'mcp__centralu__app', title: args, paths: [], centralu: { tool: 'list_items', app: 'board' } },
      })
      await emit(page, id, { type: 'tool_result', callId: 'call-miniapp', ok: true, summary: 'No item.' })
      await openFolds(page)
      const card = page.getByTestId('tool-card').first()
      const cut = (el: Element) => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'
      expect(await card.getByTestId('tool-card-title').evaluate(cut)).toBe(true)
      await expect(card.getByTestId('tool-card-input')).toHaveCount(0)
      await card.getByTestId('tool-card-toggle').click()
      const input = card.getByTestId('tool-card-input').locator('pre')
      await expect(input).toHaveText(args)
      expect(await input.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true)
      await expect(card.getByTestId('tool-card-output')).toHaveText('No item.')
    })

    test('a failed send says why, and its mark never overlaps the session pill (#1544)', async ({ page }) => {
      await setup(page, ['/tmp/consumer'])
      const child = await newSession(page, 'consumer')
      const parent = await newSession(page, 'consumer')
      await emit(page, child, { type: 'session_title', title: 'Release without bump PR (design review of the long name)', auto: false })
      await emit(page, parent, { type: 'state_change', state: 'working' })
      await emit(page, parent, {
        type: 'tool_call',
        callId: 'call-send',
        summary: {
          tool: 'mcp__centralu__mail',
          title: 'Good. Merge the release PR now and tell me when it is done',
          paths: [],
          centralu: { tool: 'mail', label: 'Sent mail', sessionId: child },
        },
      })
      await emit(page, parent, {
        type: 'tool_result',
        callId: 'call-send',
        ok: false,
        summary: 'Not sent: "Release without bump PR" is archived and reads no mail.\nInstead: read what it did with sessions(action="read").',
      })
      await openFolds(page)
      const card = page.getByTestId('tool-card').first()
      await expect(card.getByTestId('tool-card-toggle')).toHaveAttribute('aria-expanded', 'false')
      for (const width of [1280, 900, 480]) {
        await page.setViewportSize({ width, height: 800 })
        const mark = card.getByTestId('centralu-call-failed')
        const pill = card.getByTestId('centralu-call-open')
        await expect(mark).toBeVisible()
        await expect(pill).toBeVisible()
        const [a, b] = await card.evaluate((el) =>
          ['centralu-call-failed', 'centralu-call-open'].map((id) => el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().toJSON() as DOMRect),
        )
        const apart = a!.x + a!.width <= b!.x + 0.5 || b!.x + b!.width <= a!.x + 0.5 || a!.y + a!.height <= b!.y + 0.5 || b!.y + b!.height <= a!.y + 0.5
        expect(apart, `at ${width}px the failed mark ${JSON.stringify(a)} overlaps the pill ${JSON.stringify(b)}`).toBe(true)
        const cardBox = await card.boundingBox()
        const room = ({ 1280: 600, 900: 250 } as Record<number, number>)[width]
        if (room !== undefined) expect(cardBox!.width, `at ${width}px the card is ${cardBox!.width}px wide`).toBeGreaterThanOrEqual(room)
        if (cardBox!.width >= 200) expect(await card.getByTestId('centralu-call-label').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `at ${width}px the label is cut`).toBe(true)
        for (const [id, least] of [['tool-card-title', 80], ['centralu-call-reason', 100]] as const) {
          const box = await card.getByTestId(id).boundingBox()
          await expect(card.getByTestId(id)).toBeVisible()
          expect(box!.width, `at ${width}px (card ${cardBox!.width}px) ${id} is ${box!.width}px wide`).toBeGreaterThan(0)
          if (cardBox!.width >= 200) expect(box!.width, `at ${width}px (card ${cardBox!.width}px) ${id} is ${box!.width}px wide`).toBeGreaterThanOrEqual(least)
        }
      }
      await expect(card.getByTestId('centralu-call-reason')).toContainText('is archived and reads no mail')
    })
  })
}
