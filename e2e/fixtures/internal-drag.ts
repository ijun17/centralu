import { expect, test, type Page } from '@playwright/test'
import { addSessionPanels, newSession, panels, setup } from './project-screen.js'

const SHOT = 'screenshot-in-the-conversation.png'
const OS_FILE = 'from-finder.pdf'

async function pickUp(page: Page, selector: string, closest?: string) {
  await page.evaluate(
    ({ selector, closest, shot }) => {
      const w = window as any
      w.__dt = new DataTransfer()
      w.__dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], shot, { type: 'image/png' }))
      w.__src = closest
        ? document.querySelector(selector)!.closest(closest)!
        : document.querySelector(selector)!
      w.__src.dispatchEvent(
        new DragEvent('dragstart', { dataTransfer: w.__dt, bubbles: true, cancelable: true }),
      )
    },
    { selector, closest, shot: SHOT },
  )
}

async function letGo(page: Page, selector: string, card: string, x = 0.8): Promise<string[]> {
  await page.evaluate(
    ({ selector, card, x }) => {
      const w = window as any
      const r = document.querySelector(card)!.getBoundingClientRect()
      const at = { clientX: r.left + r.width * x, clientY: r.top + r.height / 2 }
      const el = document.querySelector(selector)!
      for (const type of ['dragenter', 'dragover'])
        el.dispatchEvent(
          new DragEvent(type, { dataTransfer: w.__dt, bubbles: true, cancelable: true, ...at }),
        )
    },
    { selector, card, x },
  )
  return page.evaluate(
    ({ selector, card, x }) => {
      const w = window as any
      const r = document.querySelector(card)!.getBoundingClientRect()
      const at = { clientX: r.left + r.width * x, clientY: r.top + r.height / 2 }
      document
        .querySelector(selector)!
        .dispatchEvent(
          new DragEvent('drop', { dataTransfer: w.__dt, bubbles: true, cancelable: true, ...at }),
        )
      w.__src.dispatchEvent(new DragEvent('dragend', { dataTransfer: w.__dt, bubbles: true }))
      return [...w.__dt.types] as string[]
    },
    { selector, card, x },
  )
}

async function dropOsFile(page: Page, selector: string) {
  await page.evaluate(
    ({ selector, name }) => {
      const dt = new DataTransfer()
      dt.items.add(new File(['content'], name, { type: 'application/pdf' }))
      document
        .querySelector(selector)!
        .dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
    },
    { selector, name: OS_FILE },
  )
}

const saved = (page: Page) =>
  page.evaluate(() => ((window as any).__mock.savedAttachments as { name: string }[]).map((a) => a.name))

const gridPanels = (page: Page) =>
  page.evaluate(() => (window as any).__store.getState().gridPanels.map((p: any) => p.sessionId) as string[])

async function openGrid(page: Page, ids: string[]) {
  await page.evaluate(
    (l) =>
      (window as any).__store
        .getState()
        .setGridPanels(l.map((sessionId: string) => ({ kind: 'session', sessionId }))),
    ids,
  )
  await page.getByTestId('grid-button').click()
  for (const id of ids) await expect(page.getByTestId(`grid-panel-${id}`)).toBeVisible()
}

async function onlyTheOsFileAttached(page: Page, at: string, panel: string) {
  await dropOsFile(page, at)
  await expect(page.locator(panel).getByTestId('attachment-list')).toContainText(OS_FILE)
  await expect(page.getByTestId('attachment-list')).toHaveCount(1)
  await expect(page.getByTestId('attachment-list')).not.toContainText(SHOT)
  expect(await saved(page)).toEqual([OS_FILE])
}

const header = (id: string) => `[data-testid="grid-panel-${id}"] [data-testid="pane-header"]`
const chat = (id: string) => `[data-testid="grid-panel-${id}"] [data-testid="chat-stream"]`
const cell = (id: string) => `[data-testid="grid-panel-${id}"]`

export function internalDragTests(): void {
  test.describe('a drag that started inside the app is never a file from the OS (#286)', () => {
    test('a grid panel carrying a screenshot as a file, dropped on another panel’s conversation, is placed and attaches nothing', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha'])
      const a = await newSession(page, 'alpha')
      const b = await newSession(page, 'alpha')
      await openGrid(page, [a, b])

      await pickUp(page, header(a))
      await expect(page.getByTestId(`grid-panel-${a}`)).toHaveClass(/opacity-40/)
      const types = await letGo(page, chat(b), cell(b))
      expect(types).toEqual(expect.arrayContaining(['Files', 'application/x-cc-session']))

      await expect.poll(() => gridPanels(page)).toEqual([b, a])
      await expect(page.getByTestId('pane-drop-target')).toHaveCount(0)
      await onlyTheOsFileAttached(page, chat(b), cell(b))
    })

    test('the same drag dropped on the other panel’s composer is placed and attaches nothing', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha'])
      const a = await newSession(page, 'alpha')
      const b = await newSession(page, 'alpha')
      await openGrid(page, [a, b])

      await pickUp(page, header(a))
      await letGo(page, `${cell(b)} [data-testid="input-dropzone"]`, cell(b))

      await expect.poll(() => gridPanels(page)).toEqual([b, a])
      await onlyTheOsFileAttached(page, `${cell(b)} [data-testid="input-dropzone"]`, cell(b))
    })

    test('a sidebar session carrying a file, dropped on a grid panel, joins the grid and attaches nothing', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha'])
      const a = await newSession(page, 'alpha')
      const b = await newSession(page, 'alpha')
      const c = await newSession(page, 'alpha')
      await openGrid(page, [a, b])

      await pickUp(page, `[data-testid="session-row-${c}"]`, 'li')
      await letGo(page, chat(b), cell(b))

      await expect.poll(() => gridPanels(page)).toEqual([a, b, c])
      await onlyTheOsFileAttached(page, chat(b), cell(b))
    })

    test('something picked up out of a conversation, which no handler of ours types, is not attached where it is dropped', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha'])
      const a = await newSession(page, 'alpha')
      const b = await newSession(page, 'alpha')
      await openGrid(page, [a, b])

      await pickUp(page, chat(a))
      const types = await letGo(page, chat(b), cell(b))
      expect(types).toContain('Files')
      expect(types).not.toContain('application/x-cc-session')

      expect(await gridPanels(page)).toEqual([a, b])
      await onlyTheOsFileAttached(page, chat(b), cell(b))
    })

    test('an evidence tab carrying a file, dropped on the session, attaches nothing', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      const tab = page.locator('[data-testid^="evidence-tab-"]').first()
      await expect(tab).toBeVisible()
      const id = await tab.getAttribute('data-testid')

      await pickUp(page, `[data-testid="${id}"]`)
      const types = await letGo(page, '[data-testid="chat-stream"]', '[data-testid="session-view"]')
      expect(types).toEqual(expect.arrayContaining(['Files', 'application/x-cc-panel-tab']))

      await onlyTheOsFileAttached(page, '[data-testid="chat-stream"]', '[data-testid="session-view"]')
    })

    test('a project-screen panel carrying a file, dropped on another session panel, is reordered and attaches nothing', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha'])
      const a = await newSession(page, 'alpha')
      const b = await newSession(page, 'alpha')
      await page.getByTestId('project-header-alpha').click()
      await addSessionPanels(page, [a, b])
      expect(await panels(page)).toEqual([`session:${a}`, `session:${b}`])

      const panel = (id: string) => `[data-testid="project-panel-session:${id}"]`
      await pickUp(page, `${panel(a)} [data-testid="pane-header"]`)
      await expect(page.locator(panel(a))).toHaveClass(/opacity-40/)
      await letGo(page, `${panel(b)} [data-testid="chat-stream"]`, panel(b))

      await expect.poll(() => panels(page)).toEqual([`session:${b}`, `session:${a}`])
      await onlyTheOsFileAttached(page, `${panel(b)} [data-testid="chat-stream"]`, panel(b))
    })

    test('a sidebar session carrying a file, dropped on the file tree, imports nothing into the project', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha'])
      const a = await newSession(page, 'alpha')
      await page.getByTestId('evidence-tab-files').click()
      await expect(page.getByTestId('file-tree')).toBeVisible()

      await pickUp(page, `[data-testid="session-row-${a}"]`, 'li')
      await letGo(page, '[data-testid="file-drop-root"]', '[data-testid="file-drop-root"]')

      await dropOsFile(page, '[data-testid="file-drop-root"]')
      await expect(page.getByTestId(`file-${OS_FILE}`)).toBeVisible()
      await expect(page.getByTestId(`file-${SHOT}`)).toHaveCount(0)
      const files = await page.evaluate(() =>
        (((window as any).__mock.fsState.entries[''] ?? []) as { name: string }[]).map((e) => e.name),
      )
      expect(files).toEqual([OS_FILE])
    })

    test('over a text field the window’s floor lets a drag from inside the app through as text, and still blocks a file from Finder', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      await page.keyboard.press('Meta+k')
      await expect(page.getByTestId('palette-input')).toBeVisible()

      const blocked = await page.evaluate(() => {
        const field = document.querySelector('[data-testid="palette-input"]')!
        const over = (fromInside: boolean) => {
          const dt = new DataTransfer()
          dt.items.add(new File(['x'], 'shot.png', { type: 'image/png' }))
          dt.setData('text/plain', 'selected conversation text')
          if (fromInside) {
            document
              .querySelector('[data-testid="chat-stream"]')!
              .dispatchEvent(
                new DragEvent('dragstart', { dataTransfer: dt, bubbles: true, cancelable: true }),
              )
          }
          const e = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })
          field.dispatchEvent(e)
          window.dispatchEvent(new DragEvent('dragend'))
          return e.defaultPrevented
        }
        return { fromInside: over(true), fromFinder: over(false) }
      })
      expect(blocked).toEqual({ fromInside: false, fromFinder: true })
    })

    test('words, a link and words around an image dragged out of the conversation land in the composer, its image attaches nothing, and the pane takes only a link from outside (#2985)', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const id = await newSession(page, 'alpha')
      await page.evaluate((sessionId) => {
        const m = (window as any).__mock
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 40
        canvas.getContext('2d')!.fillRect(0, 0, 40, 40)
        m.emit({ type: 'message_delta', sessionId, role: 'assistant', text: 'retries ran twice, see [the run](https://example.com/a)\n' })
        m.emit({ type: 'message_image', sessionId, mime: 'image/png', data: canvas.toDataURL('image/png').split(',')[1], path: null })
        m.emit({ type: 'message_delta', sessionId, role: 'assistant', text: 'second paragraph\n' })
        const w = window as any
        w.__drops = 0
        window.addEventListener('drop', () => setTimeout(() => w.__drops++))
      }, id)
      const chat = page.getByTestId('chat-stream')
      const box = page.getByTestId('input-dropzone').locator('textarea')
      const first = chat.getByText('retries ran twice')
      const image = chat.locator('img')
      await expect(chat.getByText('second paragraph')).toBeVisible()
      const pick = { position: { x: 15, y: 8 } }
      let drops = 0
      const dropped = async () => expect.poll(() => page.evaluate(() => (window as any).__drops)).toBe(++drops)
      const lands = async (text: RegExp) => {
        await dropped()
        await expect(box).toHaveValue(text)
        await box.fill('')
      }

      await first.dblclick(pick)
      await first.dragTo(box, { sourcePosition: pick.position })
      await lands(/^retries\s+$/)

      await chat.getByRole('link', { name: 'the run' }).dragTo(box)
      await lands(/https:\/\/example\.com\/a/)

      await image.dragTo(box)
      await dropped()
      await expect(box).toHaveValue('')
      await expect(page.getByTestId('attachment-list')).toHaveCount(0)
      expect(await saved(page)).toEqual([])

      const from = (await first.boundingBox())!
      const to = (await chat.getByText('second paragraph').boundingBox())!
      await page.mouse.move(from.x + 1, from.y + 8)
      await page.mouse.down()
      await page.mouse.move(to.x + to.width - 1, to.y + 8, { steps: 8 })
      await page.mouse.up()
      await first.dragTo(box, { sourcePosition: pick.position })
      await lands(/retries ran twice[^]*second paragraph/)

      await chat.getByRole('link', { name: 'the run' }).hover()
      await page.mouse.down()
      await image.hover()
      await image.hover({ position: { x: 5, y: 5 } })
      await expect(page.getByTestId('pane-drop-target')).toHaveCount(0)
      await page.mouse.up()
      await expect(box).toHaveValue('')
      await page.mouse.move(5, 5)

      await page.evaluate(() => {
        const dt = new DataTransfer()
        dt.setData('text/uri-list', 'https://example.com/outside')
        for (const type of ['dragover', 'drop']) document.querySelector('[data-testid="chat-stream"]')!.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }))
      })
      await expect(box).toHaveValue(/example\.com\/outside/)
    })
  })
}
