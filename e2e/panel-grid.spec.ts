import { expect, test, type Page } from '@playwright/test'
import { columnsThrough } from './fixtures/columns.js'
import { setup, newSession, openGrid } from './fixtures/panel.js'

test('grid: a file link opens from the project of the panel it was clicked in — not the focused panel (#182)', async ({ page }) => {
  await setup(page)
  await page.evaluate(async () => {
    await (window as never as { __store: any }).__store.getState().addProject('/tmp/beta')
  })
  const alpha = await newSession(page, 'alpha', 'claude', 'alpha task')
  const beta = await newSession(page, 'beta', 'claude', 'beta task')
  await page.evaluate((sid: string) => {
    const m = (window as never as { __mock: any }).__mock
    m.fsState.files = { ...m.fsState.files, 'src/index.ts': 'export {}' }
    m.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: 'Look at `src/index.ts`.' })
  }, beta)
  await page.evaluate(
    (id: string) => (window as never as { __store: any }).__store.getState().focusSession(id),
    alpha,
  )
  await openGrid(page, [alpha, beta])
  const betaProject = await page.evaluate(
    (id: string) => (window as never as { __store: any }).__store.getState().sessions[id].projectId,
    beta,
  )
  const link = page.getByTestId(`grid-panel-${beta}`).getByTestId('file-link')
  await expect(link).toBeVisible()

  await link.dispatchEvent('click')
  await expect(page.getByTestId('code-viewer')).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => (window as never as { __mock: any }).__mock.fileOps.filter((o: any) => o.op === 'read').at(-1)))
    .toEqual({ op: 'read', projectId: betaProject, path: 'src/index.ts', sessionId: beta })

  await page.keyboard.press('Escape')
  await link.dispatchEvent('contextmenu')
  await expect
    .poll(() => page.evaluate(() => (window as never as { __mock: any }).__mock.fileOps.filter((o: any) => o.op === 'reveal').at(-1)))
    .toEqual({ op: 'reveal', projectId: betaProject, path: 'src/index.ts', sessionId: beta })
})

test('an Assistant session can also be placed in the grid to view side by side', async ({ page }) => {
  await setup(page)
  await page.evaluate(async () => {
    const st = (window as never as { __store: any }).__store.getState()
    await st.openAssistant()
    await st.askAssistant('view it together in the grid')
  })

  const id: string = await page.evaluate(() => (window as never as { __store: any }).__store.getState().assistantId)
  await expect(page.getByTestId('assistant-button')).toHaveAttribute('draggable', 'true')

  await page.dragAndDrop('[data-testid="assistant-button"]', '[data-testid="grid-button"]')
  await expect(page.getByTestId(`grid-panel-${id}`)).toBeVisible()

  await page.evaluate((sessionId: string) => {
    ;(window as never as { __store: any }).__store.getState().focusSession(sessionId, { preferGrid: true })
  }, id)
  expect(await page.evaluate(() => (window as never as { __store: any }).__store.getState().view)).toBe('grid')
})

test('changing the text size leaves the grid in the columns it stands in, never a count neither size lays out', async ({
  page,
}) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'first')
  const b = await newSession(page, 'alpha', 'claude', 'second')
  const c = await newSession(page, 'alpha', 'claude', 'third')
  await openGrid(page, [a, b, c])
  await expect(page.getByTestId(`grid-panel-${c}`)).toBeVisible()

  const counts = await columnsThrough(page, '[data-testid="grid"] > div', () =>
    page.evaluate(() => (window as never as { __store: any }).__store.getState().setPrefs({ textSize: 1.25 })),
  )
  expect(counts).toEqual([2])
})

test('clicking a different panel\'s composer in the grid moves the picked session — the view stays the grid', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'first')
  const b = await newSession(page, 'alpha', 'claude', 'second')
  await openGrid(page, [a, b])

  await expect(page.getByTestId(`grid-panel-${b}`)).toHaveAttribute('data-focused', 'true')

  const boxA = (await page.getByTestId(`grid-panel-${a}`).boundingBox())!
  await page.mouse.move(boxA.x + boxA.width / 2, boxA.y + boxA.height - 20)
  await page.getByTestId(`grid-panel-${a}`).getByTestId('prompt-input').click()

  await expect(page.getByTestId(`grid-panel-${a}`)).toHaveAttribute('data-focused', 'true')
  await expect(page.getByTestId(`grid-panel-${b}`)).not.toHaveAttribute('data-focused', 'true')
  await expect(page.getByTestId(`grid-panel-${b}`)).toBeVisible()
})

async function panelOrder(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-testid^="grid-panel-"]')]
      .map((el) => ({ id: el.dataset.testid!.slice('grid-panel-'.length), r: el.getBoundingClientRect() }))
      .sort((p, q) => Math.round(p.r.top) - Math.round(q.r.top) || p.r.left - q.r.left)
      .map((p) => p.id),
  )
}

async function startDrag(page: Page, from: string) {
  await page.evaluate((id: string) => {
    const w = window as never as { __dt?: DataTransfer }
    w.__dt = new DataTransfer()
    document
      .querySelector(`[data-testid="grid-panel-${id}"] [data-testid="pane-header"]`)!
      .dispatchEvent(new DragEvent('dragstart', { dataTransfer: w.__dt, bubbles: true }))
  }, from)
}

async function hoverPanel(page: Page, target: string, side: 'left' | 'right') {
  await page.evaluate(
    ({ to, where }: { to: string; where: string }) => {
      const card = document.querySelector(`[data-testid="grid-panel-${to}"]`)!
      const r = card.getBoundingClientRect()
      const x = where === 'left' ? r.left + r.width * 0.2 : r.left + r.width * 0.8
      card.dispatchEvent(
        new DragEvent('dragover', {
          dataTransfer: (window as never as { __dt?: DataTransfer }).__dt,
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: r.top + r.height / 2,
        }),
      )
    },
    { to: target, where: side },
  )
}

async function dropOnPanel(page: Page, target: string, side: 'left' | 'right', from: string) {
  await page.evaluate(
    ({ to, where, src }: { to: string; where: string; src: string }) => {
      const dt = (window as never as { __dt?: DataTransfer }).__dt
      const card = document.querySelector(`[data-testid="grid-panel-${to}"]`)!
      const r = card.getBoundingClientRect()
      const x = where === 'left' ? r.left + r.width * 0.2 : r.left + r.width * 0.8
      card.dispatchEvent(
        new DragEvent('drop', {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: r.top + r.height / 2,
        }),
      )
      document
        .querySelector(`[data-testid="grid-panel-${src}"] [data-testid="pane-header"]`)!
        .dispatchEvent(new DragEvent('dragend', { dataTransfer: dt, bubbles: true }))
    },
    { to: target, where: side, src: from },
  )
}

async function cancelDrag(page: Page, from: string) {
  await page.evaluate((src: string) => {
    document
      .querySelector(`[data-testid="grid-panel-${src}"] [data-testid="pane-header"]`)!
      .dispatchEvent(
        new DragEvent('dragend', {
          dataTransfer: (window as never as { __dt?: DataTransfer }).__dt,
          bubbles: true,
        }),
      )
  }, from)
}

const storedPanels = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as never as { __store: any }).__store.getState().gridPanels.map((p: any) => p.sessionId))

test('the grid previews the rearrangement while dragging — panel sizes stay put, nothing is saved yet', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'first')
  const b = await newSession(page, 'alpha', 'claude', 'second')
  const c = await newSession(page, 'alpha', 'claude', 'third')
  await openGrid(page, [a, b, c])
  await expect(page.getByTestId(`grid-panel-${c}`)).toBeVisible()
  const sizeBefore = await page.getByTestId(`grid-panel-${b}`).boundingBox()

  await startDrag(page, a)
  await hoverPanel(page, c, 'right')
  await expect.poll(() => panelOrder(page)).toEqual([b, c, a])
  expect(await storedPanels(page)).toEqual([a, b, c])

  const sizeDuring = await page.getByTestId(`grid-panel-${b}`).boundingBox()
  expect(sizeDuring!.width).toBe(sizeBefore!.width)
  expect(sizeDuring!.height).toBe(sizeBefore!.height)

  await hoverPanel(page, c, 'left')
  await expect.poll(() => panelOrder(page)).toEqual([b, a, c])

  await cancelDrag(page, a)
  await expect.poll(() => panelOrder(page)).toEqual([a, b, c])
  expect(await storedPanels(page)).toEqual([a, b, c])
})

test('dropping leaves it exactly as previewed — the preview moves no panel node (scroll survives)', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'first')
  const b = await newSession(page, 'alpha', 'claude', 'second')
  const c = await newSession(page, 'alpha', 'claude', 'third')
  await openGrid(page, [a, b, c])
  await expect(page.getByTestId(`grid-panel-${c}`)).toBeVisible()

  await page.evaluate((sid: string) => {
    const store = (window as never as { __store: any }).__store
    store.setState({
      chat: {
        ...store.getState().chat,
        [sid]: Array.from({ length: 80 }, (_, i) => ({
          kind: i % 2 ? 'assistant' : 'user',
          seq: 1000 + i,
          text: `past conversation ${i}`,
        })),
      },
    })
  }, a)
  await page.evaluate((sid: string) => {
    const panel = document.querySelector<HTMLElement>(`[data-testid="grid-panel-${sid}"]`)!
    panel.dataset.probe = 'same-node'
    panel.querySelector<HTMLElement>('[data-testid="chat-stream"]')!.scrollTop = 40
  }, a)
  const readScroll = () =>
    page.evaluate(
      (sid: string) =>
        document.querySelector<HTMLElement>(`[data-testid="grid-panel-${sid}"] [data-testid="chat-stream"]`)!
          .scrollTop,
      a,
    )
  const afterFrames = (frames: number, write?: number) =>
    page.evaluate(
      async ({ sid, n, top }) => {
        const el = document.querySelector<HTMLElement>(`[data-testid="grid-panel-${sid}"] [data-testid="chat-stream"]`)!
        if (top !== undefined) el.scrollTop = top
        const before = el.scrollTop
        for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r))
        return { before, after: el.scrollTop }
      },
      { sid: a, n: frames, top: write },
    )
  await expect.poll(async () => (await afterFrames(2, 40)).after).toBeGreaterThan(0)
  await expect.poll(async () => {
    const { before, after } = await afterFrames(3)
    return before === after
  }).toBe(true)
  const scrolled = await readScroll()
  expect(scrolled).toBeGreaterThan(0)

  await page.evaluate(() => {
    const w = window as never as { __moved: number }
    w.__moved = 0
    const cells = document.querySelector('[data-testid^="grid-panel-"]')!.parentElement!
    new MutationObserver((m) => (w.__moved += m.length)).observe(cells, { childList: true })
  })
  await startDrag(page, a)
  await hoverPanel(page, c, 'right')
  await expect.poll(() => panelOrder(page)).toEqual([b, c, a])
  await hoverPanel(page, c, 'left')
  await expect.poll(() => panelOrder(page)).toEqual([b, a, c])
  await hoverPanel(page, c, 'right')
  await expect.poll(() => panelOrder(page)).toEqual([b, c, a])
  expect(await page.evaluate(() => (window as never as { __moved: number }).__moved)).toBe(0)

  const after = await page.evaluate((sid: string) => {
    const panel = document.querySelector<HTMLElement>(`[data-testid="grid-panel-${sid}"]`)!
    return {
      probe: panel.dataset.probe ?? null,
      scrollTop: panel.querySelector<HTMLElement>('[data-testid="chat-stream"]')!.scrollTop,
    }
  }, a)
  expect(after).toEqual({ probe: 'same-node', scrollTop: scrolled })

  await dropOnPanel(page, c, 'right', a)
  await expect.poll(() => panelOrder(page)).toEqual([b, c, a])
  expect(await storedPanels(page)).toEqual([b, c, a])
  expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-testid^="grid-panel-"]')].at(-1)!.dataset.probe)).toBe('same-node')
  expect(await readScroll()).toBe(scrolled)
})

test('a finished session opened from the inbox that is in the grid goes to that panel in the grid', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'first')
  const b = await newSession(page, 'alpha', 'claude', 'second')
  await openGrid(page, [a, b])
  await expect(page.getByTestId('grid')).toBeVisible()

  await page.evaluate((id: string) => (window as any).__store.getState().focusSession(id), a)

  await page.evaluate((id: string) => {
    const m = (window as any).__mock
    m.emit({ type: 'state_change', sessionId: id, state: 'working' })
    m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'done over here' })
    m.emit({ type: 'turn_complete', sessionId: id })
  }, b)

  await page.getByTestId('counter').click()
  await page.getByTestId(`inbox-item-${b}`).click()
  await page.getByTestId('pane-open-session').click()

  expect(await page.evaluate(() => (window as any).__store.getState().view)).toBe('grid')
  await expect(page.getByTestId(`grid-panel-${b}`)).toHaveAttribute('data-focused', 'true')
  await expect(page.getByTestId(`grid-panel-${a}`)).not.toHaveAttribute('data-focused', 'true')
  await expect(page.getByTestId(`grid-panel-${b}`).getByTestId('prompt-input')).toBeFocused()
})

test('opening the grid from its button focuses no composer', async ({ page }) => {
  await setup(page)
  const a = await newSession(page, 'alpha', 'claude', 'first')
  const b = await newSession(page, 'alpha', 'claude', 'second')
  await openGrid(page, [a, b])
  await expect(page.getByTestId(`grid-panel-${b}`)).toHaveAttribute('data-focused', 'true')
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null)).not.toBe('prompt-input')
})

test('a session that is not in the grid still goes to the focus view when opened from the inbox', async ({ page }) => {
  await setup(page)
  const onGrid = await newSession(page, 'alpha', 'claude', 'in a panel')
  const outside = await newSession(page, 'alpha', 'claude', 'session outside the panel')
  await openGrid(page, [onGrid])
  await expect(page.getByTestId('grid')).toBeVisible()

  await page.evaluate((id: string) => (window as any).__store.getState().focusSession(id), onGrid)

  await page.evaluate((id: string) => {
    const m = (window as any).__mock
    m.emit({ type: 'state_change', sessionId: id, state: 'working' })
    m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'done outside' })
    m.emit({ type: 'turn_complete', sessionId: id })
  }, outside)

  await page.getByTestId('counter').click()
  await page.getByTestId(`inbox-item-${outside}`).click()
  await page.getByTestId('pane-open-session').click()
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(outside)
  expect(await page.evaluate(() => (window as any).__store.getState().view)).toBe('focus')
})
