import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { LAYOUTS } from '@cc/protocol/sidebar-layout'
import { newSession, projectIdOf, setup } from './control.js'

const FINISHED = '<session for="sessions.finished"><row><name/></row></session>'
const KEEPS_OWN_ORDER = ['centralu', 'ground', 'dense']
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
  for (const [name, { text: layout }] of Object.entries(LAYOUTS)) {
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

      test('Control and Return opens the menu, and Escape gives the row the keyboard back (#3236)', async ({ page }) => {
        await scene(page, layout)
        const presser = row(page, 'two').getByRole('button', { name: /^Fog signal, / }).first()
        await presser.focus()
        await page.keyboard.press('Control+Enter')
        await expect(page.getByTestId('session-menu-open-two').getByRole('menuitem').first()).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('session-menu-open-two')).toHaveCount(0)
        await expect(presser).toBeFocused()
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
        const key = row(page, 'two').getByRole('button', { name: /^Fog signal, / })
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
          await drag(page, rowSelector('two'), rowSelector('one'), name === 'dense' ? { x: 0.1, y: 0.9 } : { x: 0.9, y: 0.1 })
          await expect.poll(order).toEqual(['drawn-session:two', 'drawn-session:one'])
        })
    })
  }

  test.describe('a session that changes its list (#3197)', () => {
    test('keeps its open menu, its half typed name and its focus', async ({ page }) => {
      await scene(page, LAYOUTS['by-state'].text)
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

      const key = row(page, 'two').getByRole('button', { name: /^Fog signal, / })
      await key.focus()
      await nowIn(page, 'two', 'working')
      await expect(row(page, 'two')).toHaveAttribute('data-sl-look', 'working')
      await expect(key).toBeFocused()
    })
  })

  test('a session listed twice is renamed in the row that was pressed (#3197)', async ({ page }) => {
    const twice = '<session for="sessions.finished"><row><name/></row></session><project for="projects"><session for="project.sessions"><row><name/></row></session></project>'
    await scene(page, LAYOUTS['by-state'].text)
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

  for (const [name, part, width] of [
    ['drawn only for the session on screen', '<name if="session.selected"/>', 268],
    ['hidden by style in a narrow sidebar', '<name/>', 200],
  ] as const)
    test(`a session is renamed though its name is ${name} (#3197)`, async ({ page }) => {
      await scene(page, `<style>@container (max-width: 210px) { name { display: none; } }</style><session for="sessions.finished"><row><mark/>${part}<actions/></row></session>`)
      await page.evaluate((px) => (window as unknown as AppWindow).__store.getState().setSidebarWidth(px), width)
      await expect(row(page, 'two').locator('sl-name').filter({ visible: true })).toHaveCount(0)
      await row(page, 'two').click({ button: 'right' })
      await page.getByTestId('rename-session-two').click()
      const field = page.getByTestId('rename-popover').getByTestId('session-name-input-two')
      await expect(field).toBeFocused()
      await field.fill('Fog horn')
      await field.press('Enter')
      await expect(row(page, 'two').getByRole('button', { name: /^Fog horn, / })).toHaveCount(1)
      await expect(page.getByTestId('session-name-input-two')).toHaveCount(0)
    })

  test('a name half typed moves beside the row when its name goes out of sight (#3197)', async ({ page }) => {
    await scene(page, `<session for="sessions.finished"><row><mark/><name if="sessions.waiting"/></row></session>`)
    await row(page, 'two').dblclick()
    await page.getByTestId('session-name-input-two').fill('Fog h')
    await nowIn(page, 'asks', 'idle')
    const field = page.getByTestId('rename-popover').getByTestId('session-name-input-two')
    await expect(field).toHaveValue('Fog h')
    await expect(field).toBeFocused()
  })

  test('the keyboard folds a project whatever becomes of its arrow (#3197)', async ({ page }) => {
    await scene(page, FINISHED)
    for (const arrow of ['<arrow if="project.folded"/>', '<arrow/>', '<arrow class="gone"/>']) {
      await show(page, `<style>.gone { display: none; }</style><project for="projects"><row press="fold">${arrow}<name/></row></project>${FINISHED}`)
      const drawn = page.getByTestId('drawn-sidebar')
      await drawn.getByRole('button', { name: 'Collapse alpha', exact: true }).press('Enter')
      await drawn.getByRole('button', { name: 'Expand alpha', exact: true }).press('Enter')
      await expect(drawn.getByRole('button', { name: 'Collapse alpha', exact: true })).toHaveCount(1)
    }
  })

  test('every layout shows that a worktree is proposed for a project (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS.centralu.text)
    const projectId = await projectIdOf(page, 'alpha')
    const propose = (on: boolean) => page.evaluate(([id, to]) => (window as unknown as AppWindow).__store.setState({ worktreeProposals: to ? [{ projectId: id, branch: 'feat/lamp' }] : [] }), [projectId, on] as const)
    for (const { text } of Object.values(LAYOUTS)) {
      await show(page, text)
      await propose(false)
      const dots = page.getByTestId(`drawn-project:${projectId}`).locator('sl-actions')
      await expect(page.locator('sl-actions[data-worktree-proposal]')).toHaveCount(0)
      await propose(true)
      await expect(page.locator('sl-actions[data-worktree-proposal]')).toHaveCount(1)
      await expect(dots).toBeVisible()
      await expect(dots).toHaveCSS('opacity', '1')
      await dots.getByRole('button').click()
      await expect(page.getByRole('menu')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toHaveCount(0)
    }
  })

  test('a proposed worktree shows whatever the condition of the button says (#3197)', async ({ page }) => {
    await scene(page, `<project for="projects"><row><name/><actions if="project.selected"/></row></project><project for="projects"><row><name/><actions if="sessions.stopped"/></row></project>${FINISHED}`)
    const projectId = await projectIdOf(page, 'beta')
    const dots = page.getByTestId(`drawn-project:${projectId}`).locator('sl-actions')
    const propose = (ids: string[]) => page.evaluate((now) => (window as unknown as AppWindow).__store.setState({ worktreeProposals: now.map((id) => ({ projectId: id, branch: 'feat/lamp' })) }), ids)
    await expect(dots).toHaveCount(0)
    await propose([projectId])
    await expect(dots).toHaveCount(2)
    await expect(page.locator('sl-actions')).toHaveCount(2)
    await propose([])
    await expect(dots).toHaveCount(0)
  })

  test('a name half typed stays in sight when what is around it hides again (#3197)', async ({ page }) => {
    await scene(page, '<style>.late { opacity: 0; } row:hover .late { opacity: 1; }</style><session for="sessions.finished"><row><mark/><span class="late"><name/></span></row></session>')
    const late = row(page, 'two').locator('.sl-late')
    await row(page, 'two').dblclick()
    await expect(page.getByTestId('session-name-input-two')).toBeFocused()
    await page.mouse.move(900, 500)
    await expect(row(page, 'one').locator('.sl-late')).toHaveCSS('opacity', '0')
    await expect(late).toHaveCSS('opacity', '1')
    await page.keyboard.press('Escape')
    await expect(late).toHaveCSS('opacity', '0')
  })

  test('a root mini app that cannot run is dimmed and says why (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS.centralu.text)
    const projectId = await projectIdOf(page, 'alpha')
    await page.evaluate((id) => {
      const { __store: store } = window as unknown as AppWindow
      store.setState({ externalApps: [{ appId: 'alpha', projectId: id, name: 'alpha', root: true, status: 'failed', error: 'No port was free.' }] })
    }, projectId)
    const name = page.getByTestId('drawn-sidebar').getByRole('button', { name: 'alpha — open the mini app — failed: No port was free.' })
    await expect(name).toHaveCount(1)
    await expect(page.locator('sl-project').first().locator('sl-badges > .opacity-50')).toHaveCount(1)
    await name.hover()
    await expect(page.getByTestId('project-app-status-alpha')).toHaveText('Failed: No port was free.')
  })

  test('a stopped session is announced with what stopped it (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS.centralu.text)
    const set = (now: object) =>
      page.evaluate((next) => (window as unknown as AppWindow).__store.setState((s: any) => ({ sessions: { ...s.sessions, two: { ...s.sessions.two, ...next } } })), now)
    for (const [now, said] of [
      [{ state: 'limited', interruption: { reason: 'limit' } }, 'stopped: usage limit'],
      [{ state: 'idle', interruption: { reason: 'network' } }, 'stopped: network'],
      [{ state: 'idle', interruption: { reason: 'quit' } }, 'stopped: Centralu quit or restarted'],
      [{ state: 'error', interruption: null }, 'error'],
    ] as const) {
      await set(now)
      await expect(row(page, 'two').getByRole('button', { name: `Fog signal, ${said}`, exact: true })).toHaveCount(1)
    }
  })

  test.describe('a layout file stays inside the sidebar (#3197)', () => {
    test('its style is taken under the content policy of the packaged window', async ({ page }) => {
      const policy = /style-src [^;]+/.exec(readFileSync(new URL('../../apps/desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'))![0]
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
        await scene(page, LAYOUTS['by-state'].text)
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

    test('an animation plays on what is drawn once and on the row on screen, and nowhere else', async ({ page }) => {
      const beat = '<style>@keyframes beat { to { opacity: 0.5; } } scroll, span, children, assistant { animation: beat 1s infinite; }</style>'
      const lists = ['waiting', 'finished', 'working'].map((look) => `<session for="sessions.${look}"><row><name/><span>a</span></row></session>`).join('')
      await scene(page, `${beat}<span>a</span><scroll>${lists}<project for="projects"><span>a</span><session for="project.sessions"><children/></session></project></scroll><assistant/>`)
      await row(page, 'two').click()
      const plays = (where: string) => page.locator(`${where} sl-span`).first().evaluate((el) => getComputedStyle(el).animationName)
      expect(await page.locator('.sidebar-layout > sl-span').evaluate((el) => getComputedStyle(el).animationName)).toBe('sl-beat')
      await expect.poll(() => plays(rowSelector('two'))).toBe('sl-beat')
      for (const id of ['asks', 'one']) expect(await plays(rowSelector(id))).toBe('none')
      for (const tag of ['sl-scroll', 'sl-children', 'sl-assistant']) await expect(page.locator(tag).first()).toHaveCSS('animation-name', 'none')
      expect(await plays('sl-project')).toBe('none')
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
      await scene(page, LAYOUTS['by-state'].text)
      const name = '</style><b>{project.name}</b>'
      await page.evaluate((next) => (window as unknown as AppWindow).__store.getState().rename('two', next), name)
      await expect(row(page, 'two').locator('sl-name')).toHaveText(name)
    })

    test('a file with a fault leaves the present sidebar, and Settings says so', async ({ page }) => {
      await scene(page, LAYOUTS['by-state'].text)
      await show(page, '<img src="x"/>')
      await expect(page.getByTestId('drawn-sidebar')).toHaveCount(0)
      await expect(page.getByTestId('sidebar-projects')).toBeVisible()
      await page.evaluate(() => (window as unknown as AppWindow).__store.getState().openSettingsAt('appearance'))
      await expect(page.getByTestId('settings-sidebar-layout')).toContainText('cannot read the layout')
    })
  })

  for (const [name, layout] of [
    ['a list', '<div if="projects"><project for="projects"><row><name/></row><div if="project.sessions"><session for="project.sessions"><row><name/></row></session></div></project><add-project/></div>'],
    ['itself', '<project for="projects" if="projects"><row><name/></row><session for="project.sessions" if="project.sessions"><row><name/></row></session></project>'],
    ['all with another list', '<div if="sessions.finished"><project for="projects"><row><name/></row><session for="project.sessions"><row><name/></row></session></project><add-project/></div>'],
  ] as const)
  test(`a layout that hides ${name} when it is empty still says once that there are no projects, whole, and offers to add one (#3197)`, async ({ page }) => {
    await scene(page, layout)
    const beta = await projectIdOf(page, 'beta')
    await page.evaluate((id) => (window as unknown as AppWindow).__store.setState({ startingSessions: { [id]: { tool: 'claude', had: [] } } }), beta)
    await expect(page.getByTestId(`pending-session-${beta}`)).toHaveCount(1)
    await page.evaluate(() => (window as unknown as AppWindow).__store.setState({ projects: {}, startingSessions: {} }))
    await expect(page.getByTestId('add-project')).toHaveCount(1)
    await page.evaluate(() => (window as unknown as AppWindow).__store.setState({ sessions: {} }))
    await expect(page.locator('sl-row')).toHaveCount(0)
    await expect(page.getByTestId('add-project')).toHaveCount(1)
    const says = page.getByText('No projects yet.')
    await expect(says).toHaveCount(1)
    expect(await says.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })

  test('only the row of what is on screen is the current one, its name is said once and with its state (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS['by-state'].text)
    await page.evaluate(() => (window as unknown as AppWindow).__store.getState().focusSession('under'))
    await show(page, LAYOUTS.centralu.text)
    const current = page.getByTestId('drawn-sidebar').locator('[aria-current="page"]')
    await expect(current).toHaveCount(1)
    await expect(current).toHaveAccessibleName(/^Lens math, /)
    await page.getByTestId('drawn-fold-session:one').click()
    await expect(row(page, 'one')).toHaveAttribute('data-sl-selected', '')
    await expect(current).toHaveCount(0)
    await expect(row(page, 'one').getByText('Lamp timer')).toHaveAttribute('aria-hidden', 'true')
    await show(page, LAYOUTS.dense.text)
    await expect(page.getByTestId('drawn-sidebar').getByRole('button', { name: 'alpha', exact: true })).toHaveCount(1)
    await show(page, '<project for="projects"><row press="fold"><name/></row></project><session for="sessions.paused"><row><mark/></row></session>')
    await expect(page.getByTestId('drawn-sidebar').getByRole('button', { name: 'alpha', exact: true })).toHaveCount(1)
    await expect(page.getByTestId('drawn-sidebar').getByRole('button', { name: 'Collapse alpha', exact: true })).toHaveCount(1)
    await page.evaluate(() =>
      (window as unknown as AppWindow).__store.setState((s: any) => ({ sessions: { ...s.sessions, two: { ...s.sessions.two, backgroundTasks: [{ id: 't', status: 'running', description: 'build', ambient: false }] } } })),
    )
    await expect(row(page, 'two').getByRole('button', { name: 'Fog signal, waiting on background work' })).toHaveCount(1)
  })

  test('the places a hub keeps here have no menu and cannot be dragged (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS.centralu.text)
    await page.evaluate(() => {
      const { __store: store } = window as unknown as AppWindow
      const [alpha] = Object.values<any>(store.getState().projects)
      const place = { ...alpha, id: 'place-1', name: 'shop', path: '/places/1/shop', placeOf: { hubId: 'hub', projectId: 'p-shop', hubName: 'Mac' } }
      store.setState((s: any) => ({ projects: { ...s.projects, 'place-1': place } }))
    })
    const block = page.locator('sl-project').filter({ hasText: 'shop' })
    const head = block.locator('sl-row').first()
    await expect(head).toContainText('Mac')
    await expect(head.getByRole('button', { name: /^Actions for/ })).toHaveCount(0)
    expect(await head.evaluate((el) => (el as HTMLElement).draggable)).toBe(false)
    await head.click({ button: 'right' })
    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('a name half typed is let go when its session leaves the sidebar (#3197)', async ({ page }) => {
    const both = `<session for="sessions.waiting"><row><name/></row></session>${FINISHED}`
    await scene(page, both)
    await row(page, 'two').dblclick()
    await expect(page.getByTestId('session-name-input-two')).toBeFocused()
    await nowIn(page, 'two', 'working')
    await expect(row(page, 'two')).toHaveCount(0)
    await page.evaluate(() => new Promise(requestAnimationFrame))
    await nowIn(page, 'two', 'idle')
    await expect(row(page, 'two')).toBeVisible()
    await expect(page.getByTestId('session-name-input-two')).toHaveCount(0)
  })

  test('a layout without projects still says that there are none, and shows a session that starts (#3197)', async ({ page }) => {
    await scene(page, FINISHED)
    const projectId = await projectIdOf(page, 'alpha')
    await page.evaluate((id) => (window as unknown as AppWindow).__store.setState((s: any) => ({ startingSessions: { [id]: { tool: 'claude', had: Object.keys(s.sessions) } } })), projectId)
    await expect(page.getByTestId(`pending-session-${projectId}`)).toBeVisible()
    await show(page, '<project for="projects"><row><name/></row><div if="project.folded"><session for="project.sessions"><row><name/></row></session></div></project>')
    await expect(page.getByTestId(`pending-session-${projectId}`)).toHaveCount(1)
    const above = page.locator(`[data-testid="pending-session-${projectId}"]:not([data-testid="drawn-sidebar"] *)`)
    await expect(above).toHaveCount(1)
    await show(page, '<project for="projects"><row><name/></row><div if="project.selected"><session for="project.sessions"><row><name/></row></session></div></project>')
    await page.evaluate((id) => (window as unknown as AppWindow).__store.getState().focusProject(id), projectId)
    await expect(page.getByTestId('drawn-sidebar').getByTestId(`pending-session-${projectId}`)).toHaveCount(1)
    await expect(above).toHaveCount(0)
    await page.evaluate(() => (window as unknown as AppWindow).__store.setState({ projects: {}, startingSessions: {} }))
    await expect(page.getByTestId('sidebar')).toContainText('No projects yet.')
    await expect(page.getByTestId('add-project')).toHaveCount(1)
    await show(page, LAYOUTS.dense.text)
    await expect(page.getByText('No projects yet.')).toHaveCount(1)
    await expect(page.getByTestId('add-project')).toHaveCount(1)
  })

  test('a window that opens draws the stored layout from its first frame (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS.dense.text)
    await page.addInitScript(() => {
      const seen = new Set<string>()
      Object.assign(window, { __sidebars: seen })
      new MutationObserver(() => {
        for (const id of ['sidebar-projects', 'drawn-sidebar']) if (document.querySelector(`[data-testid="${id}"]`)) seen.add(id)
      }).observe(document, { childList: true, subtree: true })
    })
    await page.reload()
    await expect(page.getByTestId('drawn-sidebar')).toBeVisible()
    await page.waitForFunction(() => (window as unknown as AppWindow).__store.getState().workspaceReady)
    await expect(page.getByTestId('drawn-sidebar')).toBeVisible()
    expect(await page.evaluate(() => [...(window as unknown as { __sidebars: Set<string> }).__sidebars])).toEqual(['drawn-sidebar'])
  })

  test('the layout “ground” draws its ground behind an open project only, and says how many rows a list has (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS.ground.text)
    const ground = page.locator('sl-project').first().locator('.sl-ground')
    await expect(ground).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(page.locator('sl-project').first().getByRole('list').first().getByRole('listitem').filter({ has: row(page, 'two') })).toHaveCount(1)
    await page.getByTestId(/^drawn-fold-project:/).first().click()
    await expect(ground).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  })

  test('Settings goes one layout back, and to Centralu’s own (#3197)', async ({ page }) => {
    await scene(page, LAYOUTS['by-state'].text)
    const shown = () => page.evaluate(() => (window as unknown as AppWindow).__store.getState().prefs.sidebarLayout.now as string | null)
    await page.evaluate((text) => {
      const { getState } = (window as unknown as AppWindow).__store
      return getState().setPrefs({ sidebarLayout: { now: text, before: getState().prefs.sidebarLayout.now } })
    }, LAYOUTS.dense.text)
    await page.evaluate(() => (window as unknown as AppWindow).__store.getState().openSettingsAt('appearance'))
    await page.getByTestId('settings-sidebar-layout-back').click()
    await expect.poll(shown).toBe(LAYOUTS['by-state'].text)
    await page.getByTestId('settings-sidebar-layout-own').click()
    await expect.poll(shown).toBeNull()
    await page.getByTestId('settings-sidebar-layout-back').click()
    await expect.poll(shown).toBe(LAYOUTS['by-state'].text)
  })
}
