import { test, expect } from '@playwright/test'
import { setup, newSession, pickSetting, emitEvent, dropFile, seedLongChat, distanceFromBottom, nextFrames, hoverToScroll } from './fixtures/control.js'
import { openMock } from './fixtures/mock-page.js'

test('Grid — a collapsed composer expands in the panel it was dropped into', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'a')
  const a = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await newSession(page, 'alpha', 'b')
  const b = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.setViewportSize({ width: 1280, height: 320 })
  await page.evaluate((ids) => (window as any).__store.getState().setGridPanels(ids.map((sessionId: string) => ({ kind: 'session', sessionId }))), [a, b])
  await page.getByTestId('grid-button').click()
  const cell = page.getByTestId(`grid-panel-${a}`)
  await expect(cell).toBeVisible()

  const shell = cell.getByTestId('composer-shell')
  await expect(shell).not.toHaveAttribute('data-up', 'true')

  await cell
    .getByTestId('pane-header')
    .dispatchEvent('drop', { dataTransfer: await dropFile(page, 'report.pdf') })

  await expect(shell).toHaveAttribute('data-up', 'true')
  await expect(cell.getByTestId('attachment-list')).toContainText('report.pdf')

  const where = await page.evaluate(() => {
    const drafts = (window as any).__store.getState().drafts
    const out: Record<string, string[]> = {}
    for (const [id, d] of Object.entries(drafts as Record<string, any>)) {
      out[id] = d.attachments.map((x: any) => x.name)
    }
    return out
  })
  expect(where[a!]).toEqual(['report.pdf'])
  expect(where[b!] ?? []).toEqual([])
})

test('Grid — making the panel a drop target does not break reordering sessions', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'a')
  const a = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await newSession(page, 'alpha', 'b')
  const b = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((ids) => (window as any).__store.getState().setGridPanels(ids.map((sessionId: string) => ({ kind: 'session', sessionId }))), [a, b])
  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId(`grid-panel-${b}`)).toBeVisible()

  await page.evaluate(
    ({ from, to }: { from: string; to: string }) => {
      const dt = new DataTransfer()
      const header = document.querySelector(`[data-testid="grid-panel-${from}"] [data-testid="pane-header"]`)!
      header.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }))
      const card = document.querySelector(`[data-testid="grid-panel-${to}"]`)!
      const r = card.getBoundingClientRect()
      const inside = card.querySelector('[data-testid="chat-stream"]')!
      const at = { clientX: r.left + r.width * 0.8, clientY: r.top + 10 }
      const init = { dataTransfer: dt, bubbles: true, cancelable: true, ...at }
      inside.dispatchEvent(new DragEvent('dragover', init))
      inside.dispatchEvent(new DragEvent('drop', init))
    },
    { from: a!, to: b! },
  )

  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().gridPanels.map((p: any) => p.sessionId))).toEqual([b, a])
})

test('Dragging a session onto the grid button adds it to the grid', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')

  await expect(page.getByTestId('grid')).toBeVisible()
  await expect(page.getByTestId(`grid-panel-${id}`)).toBeVisible()

  await expect(page.getByTestId('evidence-panel')).toBeHidden()
})

test('A grid panel and the focus view see the same settings', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  await expect(page.getByTestId(`grid-panel-${id}`)).toBeVisible()

  await pickSetting(page, 'settings-model-opus', page.getByTestId(`grid-panel-${id}`))

  await page.getByTestId(`session-row-${id}`).click()
  await expect(page.getByTestId('settings-open')).toContainText('Opus')
})

test('Removing a session from the grid leaves it in the sidebar', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  await page.getByTestId(`grid-remove-${id}`).click()

  await expect(page.getByTestId(`grid-panel-${id}`)).toBeHidden()
  await expect(page.getByTestId(`session-row-${id}`)).toBeVisible()
})

test("A grid panel's composer is not pushed out even as the conversation grows longer", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((sid) => {
    const store = (window as any).__store
    const items = Array.from({ length: 60 }, (_, i) => ({
      kind: i % 2 ? 'assistant' : 'user',
      seq: 1000 + i,
      text: `long conversation ${i}`,
    }))
    store.setState({ chat: { ...store.getState().chat, [sid]: items } })
  }, id)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const panel = page.getByTestId(`grid-panel-${id}`)
  await expect(panel).toBeVisible()

  const composer = panel.getByTestId('prompt-input')
  await expect(composer).toBeVisible()
  const overflow = async () => {
    const box = (await composer.boundingBox())!
    const card = (await panel.boundingBox())!
    return Math.round(box.y + box.height - (card.y + card.height))
  }
  await expect.poll(overflow, { timeout: 2000 }).toBeLessThanOrEqual(1)
})

test('Picking a session from the grid navigates to that session', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  await newSession(page, 'alpha', 'second')
  const ids = await page.evaluate(() => Object.keys((window as any).__store.getState().sessions))

  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId('grid')).toBeVisible()

  await page.getByTestId(`session-row-${ids[0]}`).click()
  await expect(page.getByTestId('grid')).toBeHidden()
  await expect(page.getByTestId('session-view')).toBeVisible()
})

test('Opening a grid panel shows the most recent conversation first', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((sid) => {
    const store = (window as any).__store
    const items = Array.from({ length: 80 }, (_, i) => ({
      kind: i % 2 ? 'assistant' : 'user',
      seq: 1000 + i,
      text: `long conversation ${i} `.repeat(6),
    }))
    store.setState({ chat: { ...store.getState().chat, [sid]: items } })
  }, id)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  await expect(page.getByTestId(`grid-panel-${id}`)).toBeVisible()

  const box = await page
    .getByTestId(`grid-panel-${id}`)
    .getByTestId('chat-stream')
    .evaluate((el) => ({
      top: el.scrollTop,
      h: el.scrollHeight,
      c: el.clientHeight,
    }))
  expect(box.h).toBeGreaterThan(box.c)
  expect(box.h - box.c - box.top).toBeLessThanOrEqual(40)
})

test('A grid panel fills the remaining vertical space', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const panel = page.getByTestId(`grid-panel-${id}`)
  await expect(panel).toBeVisible()

  const card = (await panel.boundingBox())!
  const area = (await page.getByTestId('grid').boundingBox())!
  expect(card.height).toBeGreaterThan(area.height - 24)
})

test('Even with many panels, they fit the screen exactly and no scroll appears', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const ids: string[] = []
  for (const name of ['a', 'b', 'c', 'd', 'e']) {
    await newSession(page, 'alpha', name)
    ids.push(await page.evaluate(() => (window as any).__store.getState().focusedSessionId))
  }
  await page.evaluate((list) => (window as any).__store.getState().setGridPanels(list.map((sessionId: string) => ({ kind: 'session', sessionId }))), ids)
  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId(`grid-panel-${ids[4]}`)).toBeVisible()

  const scroll = await page.getByTestId('grid').evaluate((el) => ({
    h: el.scrollHeight,
    c: el.clientHeight,
  }))
  expect(scroll.h).toBeLessThanOrEqual(scroll.c + 1)

  const area = (await page.getByTestId('grid').boundingBox())!
  const last = (await page.getByTestId(`grid-panel-${ids[4]}`).boundingBox())!
  expect(last.y + last.height).toBeLessThanOrEqual(area.y + area.height + 1)
})

test('Conversation text can be selected inside a grid panel', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await page.evaluate((sid) => {
    const store = (window as any).__store
    store.setState({
      chat: {
        ...store.getState().chat,
        [sid]: [{ kind: 'assistant', seq: 1, text: 'a sentence that must be selectable' }],
      },
    })
  }, id)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const panel = page.getByTestId(`grid-panel-${id}`)
  await expect(panel).toBeVisible()

  const draggableAncestor = await panel.getByTestId('chat-stream').evaluate((el) => {
    for (let n: HTMLElement | null = el as HTMLElement; n; n = n.parentElement) {
      if (n.getAttribute('draggable') === 'true') return n.getAttribute('data-testid') ?? 'unknown'
    }
    return null
  })
  expect(draggableAncestor).toBeNull()
})

test("Dragging a grid panel's header does not move the app window", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const header = page.getByTestId(`grid-panel-${id}`).getByTestId('pane-header')
  await expect(header).toBeVisible()

  await page.evaluate(() => ((window as any).__mock.windowDrags = 0))
  const box = (await header.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 40)
  await page.mouse.up()

  expect(await page.evaluate(() => (window as any).__mock.windowDrags)).toBe(0)
  await expect(header).toHaveAttribute('draggable', 'true')
})

test('A session never opened before still shows its conversation in the grid', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((sid) => {
    const m = (window as any).__mock
    m.heldMessages.set(sid, [
      {
        sessionId: sid,
        seq: 1,
        role: 'user',
        kind: 'text',
        payload: { text: 'a saved old question' },
        ts: Date.now(),
      },
      {
        sessionId: sid,
        seq: 2,
        role: 'assistant',
        kind: 'text',
        payload: { text: 'a saved old answer' },
        ts: Date.now(),
      },
    ])
    const store = (window as any).__store
    store.setState({ chat: {}, history: {}, focusedSessionId: null })
  }, id)

  await page.evaluate((sid) => (window as any).__store.getState().setGridPanels([{ kind: 'session', sessionId: sid }]), id)
  await page.getByTestId('grid-button').click()

  await expect(page.getByTestId(`grid-panel-${id}`)).toContainText('a saved old answer')
})

test("A grid panel's restart and remove buttons share the same size and the same row", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const panel = page.getByTestId(`grid-panel-${id}`)
  await expect(panel).toBeVisible()

  const restart = (await panel.getByTestId('restart-session').boundingBox())!
  const remove = (await page.getByTestId(`grid-remove-${id}`).boundingBox())!

  expect(Math.abs(restart.width - remove.width)).toBeLessThanOrEqual(1)
  expect(Math.abs(restart.height - remove.height)).toBeLessThanOrEqual(1)
  expect(Math.abs(restart.y + restart.height / 2 - (remove.y + remove.height / 2))).toBeLessThanOrEqual(1)
})

test('Clicking the grid button again does not turn it off — leaving requires picking something else', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId('grid')).toBeVisible()

  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId('grid')).toBeVisible()

  await page.getByTestId(`session-row-${id}`).click()
  await expect(page.getByTestId('grid')).toBeHidden()
})

test('A draft in the grid survives switching screens and coming back', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const panel = page.getByTestId(`grid-panel-${id}`)
  await panel.getByTestId('prompt-input').fill('text being written in the grid')

  await page.getByTestId(`session-row-${id}`).click()
  await expect(page.getByTestId('prompt-input')).toHaveValue('text being written in the grid')

  await page.getByTestId('grid-button').click()
  await expect(panel.getByTestId('prompt-input')).toHaveValue('text being written in the grid')
})

test('Entering the grid leaves only the grid marked as selected in the sidebar', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  const row = page.getByTestId(`session-row-${id}`)
  await row.click()
  const focusedClass = (await row.getAttribute('class')) ?? ''

  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId('grid')).toBeVisible()

  expect(await row.getAttribute('class')).not.toBe(focusedClass)
  await expect(page.getByTestId('grid-button')).toHaveAttribute('aria-pressed', 'true')

  await row.click()
  expect(await row.getAttribute('class')).toBe(focusedClass)
})

test('The drop position is shown left or right while dragging a panel', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'a')
  const a = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await newSession(page, 'alpha', 'b')
  const b = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.evaluate((ids) => (window as any).__store.getState().setGridPanels(ids.map((sessionId: string) => ({ kind: 'session', sessionId }))), [a, b])
  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId(`grid-panel-${b}`)).toBeVisible()

  const hover = (side: 'left' | 'right') =>
    page.evaluate(
      ({ from, to, where }: { from: string; to: string; where: string }) => {
        const dt = new DataTransfer()
        const header = document
          .querySelector(`[data-testid="grid-panel-${from}"]`)!
          .querySelector('[data-testid="pane-header"]')!
        header.dispatchEvent(new DragEvent('dragstart', { dataTransfer: dt, bubbles: true }))
        const card = document.querySelector(`[data-testid="grid-panel-${to}"]`)!
        const r = card.getBoundingClientRect()
        const x = where === 'left' ? r.left + r.width * 0.2 : r.left + r.width * 0.8
        card.dispatchEvent(
          new DragEvent('dragover', {
            dataTransfer: dt,
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: r.top + 10,
          }),
        )
      },
      { from: a!, to: b!, where: side },
    )

  await hover('left')
  await expect(page.getByTestId(`grid-panel-${b}`)).toHaveAttribute('data-drop', 'before')

  await hover('right')
  await expect(page.getByTestId(`grid-panel-${b}`)).toHaveAttribute('data-drop', 'after')

  const cls = (await page.getByTestId(`grid-panel-${a}`).getAttribute('class')) ?? ''
  expect(cls).toContain('opacity-40')

  const lifted = await page.evaluate((from: string) => {
    let captured: string | null = null
    const real = DataTransfer.prototype.setDragImage
    DataTransfer.prototype.setDragImage = function (el: Element, x: number, y: number) {
      captured = (el as HTMLElement).getAttribute('data-testid')
      return real.call(this, el, x, y)
    }
    const header = document
      .querySelector(`[data-testid="grid-panel-${from}"]`)!
      .querySelector('[data-testid="pane-header"]')!
    header.dispatchEvent(new DragEvent('dragstart', { dataTransfer: new DataTransfer(), bubbles: true }))
    DataTransfer.prototype.setDragImage = real
    return captured
  }, a!)
  expect(lifted).toBe(`grid-panel-${a}`)
})

test('Grid: only the responding panel has the answering border', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first')
  const a = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await newSession(page, 'alpha', 'second')
  const b = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  await page.dragAndDrop(`[data-testid="session-row-${a}"]`, '[data-testid="grid-button"]')
  await page.dragAndDrop(`[data-testid="session-row-${b}"]`, '[data-testid="grid-button"]')

  const panelA = page.getByTestId(`grid-panel-${a}`)
  const panelB = page.getByTestId(`grid-panel-${b}`)

  for (const idx of [0, 1]) await emitEvent(page, idx, { type: 'turn_complete' })
  await expect(panelA).toHaveAttribute('data-look', 'finished')
  await expect(panelB).toHaveAttribute('data-look', 'finished')

  await page.getByTestId(`grid-panel-${a}`).getByTestId('prompt-input').fill('something that takes a while')
  await page.getByTestId(`grid-panel-${a}`).getByTestId('send').click()

  await expect(panelA).toHaveAttribute('data-look', 'working')
  await expect(panelB).toHaveAttribute('data-look', 'finished')
})

test('stuck to the bottom of a grid panel, still there after looking away (#31)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await seedLongChat(page, id)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const stream = page.getByTestId(`grid-panel-${id}`).getByTestId('chat-stream')
  await expect(stream).toBeVisible()
  await expect.poll(() => distanceFromBottom(stream)).toBeLessThanOrEqual(80)

  await page.getByTestId(`session-row-${id}`).click()
  await page.getByTestId('grid-button').click()
  await expect(stream).toBeVisible()

  await expect.poll(() => distanceFromBottom(stream)).toBeLessThanOrEqual(80)
})

test('a wheel just after the pointer reaches a grid panel scrolls it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await seedLongChat(page, id)
  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const stream = page.getByTestId(`grid-panel-${id}`).getByTestId('chat-stream')
  await expect(stream).toBeVisible()
  await expect.poll(() => distanceFromBottom(stream)).toBeLessThanOrEqual(80)

  await stream.hover()
  await expect.poll(() => stream.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
  await nextFrames(page, 2)
  await page.mouse.wheel(0, -4000)
  await expect.poll(() => distanceFromBottom(stream)).toBeGreaterThan(80)
})

test('scrolled up to read, a grid panel does not yank you back down (#31)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await seedLongChat(page, id)

  await page.dragAndDrop(`[data-testid="session-row-${id}"]`, '[data-testid="grid-button"]')
  const stream = page.getByTestId(`grid-panel-${id}`).getByTestId('chat-stream')
  await expect(stream).toBeVisible()
  await expect.poll(() => distanceFromBottom(stream)).toBeLessThanOrEqual(80)

  await hoverToScroll(stream)
  await page.mouse.wheel(0, -4000)
  await expect.poll(() => distanceFromBottom(stream)).toBeGreaterThan(80)

  await page.getByTestId(`session-row-${id}`).click()
  await page.getByTestId('grid-button').click()
  await expect(stream).toBeVisible()

  await nextFrames(page, 40)
  expect(await distanceFromBottom(stream)).toBeGreaterThan(80)
})

test('Closing and restarting from the grid returns to the grid', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await page.evaluate((sid: string) => (window as any).__store.getState().setGridPanels([{ kind: 'session', sessionId: sid }]), id)
  await page.getByTestId('grid-button').click()
  await expect(page.getByTestId('grid')).toBeVisible()

  await openMock(page)
  await expect(page.getByTestId('add-project')).toBeVisible()
  await expect(page.getByTestId('intro')).toHaveCount(0)
  await page.evaluate((p: string) => {
    ;(window as any).__mock.nextPickedDirectory = p
  }, '/tmp/alpha')
  await page.getByTestId('add-project').click()

  await expect(page.getByTestId('grid')).toBeVisible()
})
