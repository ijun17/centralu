import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { PRESENT_LAYOUT } from '@cc/protocol'
import { newSession, projectIdOf, setup } from './control.js'

const textOf = (file: URL) => readFileSync(file, 'utf8')

const LAYOUTS = {
  'the present sidebar': PRESENT_LAYOUT,
  'by state': textOf(new URL('../../packages/protocol/src/sidebar-layout/examples/2-by-state.html', import.meta.url)),
  'very dense': textOf(new URL('../../packages/protocol/src/sidebar-layout/examples/3-dense.html', import.meta.url)),
  'one set': textOf(new URL('../../packages/protocol/src/sidebar-layout/examples/4-one-set.html', import.meta.url)),
}
const FINISHED = '<session for="sessions.finished"><row><name/></row></session>'
const KEEPS_OWN_ORDER = ['the present sidebar', 'very dense', 'one set']
const SESSION_TYPE = 'application/x-cc-session'

type AppWindow = { __mock: any; __store: any; __held: DataTransfer }

const show = (page: Page, now: string | null) => page.evaluate((text) => (window as unknown as AppWindow).__store.getState().setPrefs({ sidebarLayout: { now: text, before: null } }), now)
const row = (page: Page, id: string) => page.getByTestId(`drawn-session:${id}`)
const focused = (page: Page) => page.evaluate(() => (window as unknown as AppWindow).__store.getState().focusedSessionId as string)
const nowIn = (page: Page, sessionId: string, state: string) =>
  page.evaluate(([id, to]) => (window as unknown as AppWindow).__mock.emit({ type: 'state_change', sessionId: id, state: to }), [sessionId, state])

async function scene(page: Page, layout: string): Promise<string> {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  const first = await newSession(page, 'alpha', 'Begin')
  const projectId = await projectIdOf(page, 'alpha')
  await page.evaluate((project) => {
    const { __mock: mock } = window as unknown as AppWindow
    const [base] = mock.heldSessions.values()
    const add = (id: string, name: string, extra: object = {}) => {
      const session = { ...base, id, name, projectId: project, state: 'idle', worktree: null, parentSessionId: null, askedBy: null, appId: null, starred: false, ...extra }
      mock.heldSessions.set(id, session)
      mock.emit({ type: 'session_created', sessionId: id, session })
    }
    add('one', 'Lamp timer')
    add('two', 'Fog signal')
    add('asks', 'Stair repair', { state: 'waiting_approval' })
    add('under', 'Lens math', { parentSessionId: 'one', askedBy: 'one' })
  }, projectId)
  await show(page, layout)
  await expect(page.getByTestId('drawn-sidebar')).toBeVisible()
  await expect(row(page, 'two')).toBeVisible()
  return first
}

async function drag(page: Page, from: string, to: string, at: { x: number; y: number }): Promise<void> {
  await page.evaluate(
    ({ from, to, at }) => {
      const w = window as unknown as AppWindow
      const box = document.querySelector(to)!.getBoundingClientRect()
      const send = (type: string, selector: string) =>
        document.querySelector(selector)!.dispatchEvent(
          new DragEvent(type, { dataTransfer: w.__held, bubbles: true, cancelable: true, clientX: box.left + box.width * at.x, clientY: box.top + box.height * at.y }),
        )
      w.__held = new DataTransfer()
      send('dragstart', from)
      send('dragover', to)
    },
    { from, to, at },
  )
  await page.evaluate(
    ({ from, to, at }) => {
      const w = window as unknown as AppWindow
      const box = document.querySelector(to)!.getBoundingClientRect()
      const point = { clientX: box.left + box.width * at.x, clientY: box.top + box.height * at.y }
      document.querySelector(to)!.dispatchEvent(new DragEvent('drop', { dataTransfer: w.__held, bubbles: true, cancelable: true, ...point }))
      document.querySelector(from)!.dispatchEvent(new DragEvent('dragend', { dataTransfer: w.__held, bubbles: true }))
    },
    { from, to, at },
  )
}
const rowSelector = (id: string) => `[data-testid="drawn-session:${id}"]`

export function sidebarLayoutTests(): void {
  for (const [name, layout] of Object.entries(LAYOUTS)) {
    test.describe(`a layout file draws ${name} (#3197)`, () => {
      test('a press opens, the right button has the menu, and the menu acts', async ({ page }) => {
        await scene(page, layout)
        await row(page, 'two').click()
        await expect.poll(() => focused(page)).toBe('two')
        await expect(row(page, 'two')).toHaveAttribute('data-sl-selected', '')
        await row(page, 'two').click({ button: 'right' })
        await expect(page.getByTestId('session-menu-open-two')).toBeVisible()
        await page.getByTestId('delete-session-two').click()
        await expect(page.getByTestId('session-menu-open-two')).toBeHidden()
        await expect(page.getByRole('dialog')).toContainText('Fog signal')
      })

      test('renaming from the row', async ({ page }) => {
        await scene(page, layout)
        await row(page, 'two').dblclick()
        const field = page.getByTestId('session-name-input-two')
        await expect(field).toBeFocused()
        await field.fill('Fog horn')
        await field.press('Enter')
        await expect(field).toHaveCount(0)
        await expect.poll(() => page.evaluate(() => (window as unknown as AppWindow).__store.getState().sessions.two.name)).toBe('Fog horn')
      })

      test('the keyboard reaches a row by its name and opens it', async ({ page }) => {
        await scene(page, layout)
        const key = row(page, 'two').getByRole('button', { name: 'Fog signal', exact: true })
        await key.focus()
        await expect(key).toBeFocused()
        await page.keyboard.press('Enter')
        await expect.poll(() => focused(page)).toBe('two')
        await expect(key).toHaveAttribute('aria-current', 'page')
      })

      test('a row dragged into Grid is placed there', async ({ page }) => {
        const first = await scene(page, layout)
        await page.evaluate((sessionId) => (window as unknown as AppWindow).__store.getState().setGridPanels([{ kind: 'session', sessionId }]), first)
        await page.keyboard.press('ControlOrMeta+k')
        await page.getByTestId('palette-input').fill('Grid')
        await page.getByTestId('palette-item-action').filter({ hasText: 'side by side' }).click()
        await expect(page.getByTestId(`grid-panel-${first}`)).toBeVisible()
        await drag(page, rowSelector('two'), `[data-testid="grid-panel-${first}"]`, { x: 0.8, y: 0.5 })
        await expect.poll(() => page.evaluate(() => (window as unknown as AppWindow).__store.getState().gridPanels.map((p: { sessionId: string }) => p.sessionId))).toEqual([first, 'two'])
        expect(await page.evaluate((type) => (window as unknown as AppWindow).__held.getData(type), SESSION_TYPE)).toBe('two')
      })

      if (KEEPS_OWN_ORDER.includes(name))
        test('a row dropped before its sibling changes the order', async ({ page }) => {
          await scene(page, layout)
          const order = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="drawn-session:one"], [data-testid="drawn-session:two"]')].map((el) => el.getAttribute('data-testid')))
          expect(await order()).toEqual(['drawn-session:one', 'drawn-session:two'])
          await drag(page, rowSelector('two'), rowSelector('one'), { x: 0.1, y: 0.1 })
          await expect.poll(order).toEqual(['drawn-session:two', 'drawn-session:one'])
        })
    })
  }

  test.describe('a session that changes its list (#3197)', () => {
    test('keeps its open menu, its half typed name and its focus', async ({ page }) => {
      await scene(page, LAYOUTS['by state'])
      await row(page, 'two').click({ button: 'right' })
      await nowIn(page, 'two', 'working')
      await expect(row(page, 'two')).toHaveAttribute('data-sl-look', 'working')
      await expect(page.getByTestId('session-menu-open-two')).toBeVisible()
      await page.getByTestId('rename-session-two').click()

      const field = page.getByTestId('session-name-input-two')
      await field.fill('Fog h')
      await nowIn(page, 'two', 'idle')
      await expect(row(page, 'two')).toHaveAttribute('data-sl-look', 'finished')
      await expect(field).toBeFocused()
      await page.keyboard.type('orn')
      await expect(field).toHaveValue('Fog horn')
      await field.press('Escape')

      const key = row(page, 'two').getByRole('button', { name: 'Fog signal', exact: true })
      await key.focus()
      await nowIn(page, 'two', 'working')
      await expect(row(page, 'two')).toHaveAttribute('data-sl-look', 'working')
      await expect(key).toBeFocused()
    })
  })

  test('a session listed twice is renamed in the row that was pressed (#3197)', async ({ page }) => {
    const twice = '<session for="sessions.finished"><row><name/></row></session><project for="projects"><session for="project.sessions"><row><name/></row></session></project>'
    await scene(page, LAYOUTS['by state'])
    await show(page, twice)
    await expect(row(page, 'two')).toHaveCount(2)
    await row(page, 'two').first().dblclick()
    const field = page.getByTestId('session-name-input-two')
    await expect(field).toHaveCount(1)
    await expect(field).toBeFocused()
    await field.fill('Fog horn')
    await field.press('Enter')
    await expect(row(page, 'two').locator('sl-name')).toHaveText(['Fog horn', 'Fog horn'])
  })

  test.describe('a layout file stays inside the sidebar (#3197)', () => {
    test('its style is taken under the content policy of the packaged window', async ({ page }) => {
      const policy = /style-src [^;]+/.exec(textOf(new URL('../../apps/desktop/src-tauri/tauri.conf.json', import.meta.url)))![0]
      await page.route('**/?mock=1', async (route) => {
        const answer = await route.fetch()
        await route.fulfill({ response: answer, headers: { ...answer.headers(), 'content-security-policy': policy } })
      })
      const refused: string[] = []
      page.on('console', (line) => /content security policy/i.test(line.text()) && refused.push(line.text()))
      await scene(page, '<style>row { background-color: #123456; }</style><session for="sessions.finished"><row><name/></row></session>')
      await expect(row(page, 'two')).toHaveCSS('background-color', 'rgb(18, 52, 86)')
      expect(refused).toEqual([])
    })

    for (const across of [1280, 480])
      test(`the largest things it can ask for cover nothing outside, ${across} px wide`, async ({ page }) => {
        const huge = `<style>
          div { width: 1000em; height: 1000em; min-width: 1000em; background-color: #ff0000; transform: translate(1000px, 0) scale(10); }
          row { width: 1000px; height: 1000px; background-color: #ff0000; transform: scale(10); }
        </style><session for="sessions.finished"><row><name/></row></session><div/>`
        await scene(page, LAYOUTS['by state'])
        await page.setViewportSize({ width: across, height: 860 })
        const sidebar = page.getByTestId('sidebar')
        if (across === 480) {
          await expect(sidebar).toHaveAttribute('data-shown', 'false')
          await page.getByTestId('sidebar-toggle').click()
        }
        await expect(sidebar).toHaveAttribute('data-shown', 'true')
        await expect.poll(async () => (await sidebar.boundingBox())!.x).toBe(0)
        const before = (await sidebar.boundingBox())!
        await show(page, huge)
        await expect(row(page, 'two')).toHaveCSS('background-color', 'rgb(255, 0, 0)')
        expect(await sidebar.boundingBox()).toEqual(before)
        const covered = await page.evaluate(({ x, y, width, height }) => {
          const drawn = document.querySelector('[data-testid="drawn-sidebar"]')!
          const inside = (left: number, top: number) => left >= x && left <= x + width && top >= y && top <= y + height
          const out: string[] = []
          for (let left = 2; left < innerWidth; left += 20)
            for (let top = 2; top < innerHeight; top += 20) if (!inside(left, top) && drawn.contains(document.elementFromPoint(left, top))) out.push(`${left},${top}`)
          return out
        }, before)
        expect(covered).toEqual([])
        const handle = (await page.getByTestId('sidebar-resize').boundingBox())!
        const onTop = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('[data-testid]')?.getAttribute('data-testid'), [handle.x + handle.width / 2 - 1, handle.y + handle.height / 2])
        expect(onTop).toBe('sidebar-resize')
      })

    test('a person who wants less motion sees none, also on an element without a class', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await scene(page, `<style>@keyframes beat { to { opacity: 0; } } div, add-project, row { animation: beat 1s infinite; transition: opacity 1s; }</style><div>a</div><add-project/>${FINISHED}`)
      for (const tag of ['sl-div', 'sl-add-project', 'sl-row']) {
        await expect(page.locator(tag).first()).toHaveCSS('animation-name', 'none')
        await expect(page.locator(tag).first()).toHaveCSS('transition-duration', '0s')
      }
    })

    test('the question whether to trust a folder stands above it and can be pressed', async ({ page }) => {
      await scene(page, `<style>div { width: 1000px; height: 1000px; background-color: #ff0000; transform: translate(-100px, -500px) scale(10); }</style>${FINISHED}<div/>`)
      const beta = await projectIdOf(page, 'beta')
      await page.evaluate((trustAsk) => (window as unknown as AppWindow).__store.setState({ trustAsk }), beta)
      await page.getByTestId('trust-ask-no-beta').click()
      await expect(page.getByTestId('trust-ask-beta')).toHaveCount(0)
    })

    test('names a session gives itself are text', async ({ page }) => {
      await scene(page, LAYOUTS['by state'])
      const name = '</style><b>{project.name}</b>'
      await page.evaluate((next) => (window as unknown as AppWindow).__store.getState().rename('two', next), name)
      await expect(row(page, 'two').locator('sl-name')).toHaveText(name)
    })

    test('a file with a fault leaves the present sidebar', async ({ page }) => {
      await scene(page, LAYOUTS['by state'])
      await show(page, '<img src="x"/>')
      await expect(page.getByTestId('drawn-sidebar')).toHaveCount(0)
      await expect(page.getByTestId('sidebar-projects')).toBeVisible()
    })
  })

  test('Settings goes one layout back, and to Centralu’s own (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS['by state'])
    const shown = () => page.evaluate(() => (window as unknown as AppWindow).__store.getState().prefs.sidebarLayout.now as string | null)
    await page.evaluate((text) => {
      const { getState } = (window as unknown as AppWindow).__store
      return getState().setPrefs({ sidebarLayout: { now: text, before: getState().prefs.sidebarLayout.now } })
    }, LAYOUTS['very dense'])
    await page.evaluate(() => (window as unknown as AppWindow).__store.getState().openSettingsAt('appearance'))
    await page.getByTestId('settings-sidebar-layout-back').click()
    await expect.poll(shown).toBe(LAYOUTS['by state'])
    await page.getByTestId('settings-sidebar-layout-own').click()
    await expect.poll(shown).toBeNull()
    await page.getByTestId('settings-sidebar-layout-back').click()
    await expect.poll(shown).toBe(LAYOUTS['by state'])
  })
}
