import { expect, test, type Page } from '@playwright/test'
import { LAYOUTS } from '@cc/protocol/sidebar-layout'
import { newSession, nextFrames, setup } from './control.js'

type AppWindow = { __mock: any; __store: any }

const panel = (page: Page) => page.getByTestId('assistant-sessions-panel')
const rail = (page: Page) => page.getByTestId('assistant-sessions-rail')
const button = (page: Page) => page.getByTestId('assistant-button')
const conversation = (page: Page) => page.getByTestId('session-view')
const row = (page: Page, name: string) => page.getByTestId(`assistant-session-orc-child-${name}`)
const focused = (page: Page) => page.evaluate(() => (window as unknown as AppWindow).__store.getState().focusedSessionId as string | null)
const saved = (page: Page) => page.evaluate(() => (window as unknown as AppWindow).__mock.workspaceSnapshot)

async function start(page: Page, name: string, by: 'the Assistant' | 'an earlier one' = 'the Assistant') {
  await page.evaluate(
    async ({ name, earlier }) => {
      const { __mock: mock } = window as unknown as AppWindow
      const assistant = await mock.assistant.get()
      const session = { ...assistant, id: `orc-child-${name}`, kind: 'worker', name, askedBy: earlier ? 'orc-gone' : assistant.id }
      mock.heldSessions.set(session.id, session)
      mock.emit({ type: 'session_created', sessionId: session.id, session })
    },
    { name, earlier: by === 'an earlier one' },
  )
}

const now = (page: Page, name: string, state: string) =>
  page.evaluate(({ id, state }) => (window as unknown as AppWindow).__mock.emit({ type: 'state_change', sessionId: id, state }), { id: `orc-child-${name}`, state })

export async function assistantWith(page: Page, ...names: string[]) {
  await setup(page, { projects: ['/tmp/consumer'] })
  await page.evaluate(() => (window as unknown as AppWindow).__mock.assistant.get())
  for (const name of names) await start(page, name)
  await button(page).click()
  await expect(conversation(page)).toBeVisible()
}

export { now as assistantSessionNow, row as assistantSessionRow }

async function settled(page: Page) {
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition).length)).toBe(0)
}

async function widthRuns(page: Page, property = 'width', part = 'assistant-sessions-panel') {
  await page.evaluate(({ property, part }) => {
    const seen = window as unknown as { __widthRuns: number }
    seen.__widthRuns = 0
    document.addEventListener('transitionrun', (e) => {
      if (e.propertyName === property && (e.target as HTMLElement).dataset.testid === part) seen.__widthRuns++
    })
  }, { property, part })
  return () => page.evaluate(() => (window as unknown as { __widthRuns: number }).__widthRuns)
}

export function assistantSessionsTests(): void {
  test.describe("the Assistant's sessions stand in a panel at its right (#3257)", () => {
    test('the panel lists them at once with their number and state, and the sidebar lists none', async ({ page }) => {
      await assistantWith(page, 'alpha', 'beta')
      await now(page, 'beta', 'working')
      await expect(page.getByTestId('assistant-sessions-heading')).toHaveText('Sessions2')
      await expect(row(page, 'alpha')).toHaveText(/alphaIdle$/)
      await expect(row(page, 'beta')).toHaveText(/betaWorking$/)
      await expect(page.getByTestId('sidebar').getByText('alpha')).toHaveCount(0)
      await expect(button(page)).toHaveText('Assistant')
    })

    test('it stands only with the Assistant or one of its sessions on screen', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await expect(panel(page)).toBeVisible()
      await page.getByTestId('grid-button').click()
      await expect(panel(page)).toHaveCount(0)
      await newSession(page, 'consumer')
      await expect(page.getByTestId('evidence-panel')).toBeVisible()
      await expect(panel(page)).toHaveCount(0)
    })

    test('without a session there is no panel, and the first one that starts brings it', async ({ page }) => {
      await assistantWith(page)
      await expect(panel(page)).toHaveCount(0)
      await expect(rail(page)).toHaveCount(0)
      const grew = await widthRuns(page)
      await start(page, 'late')
      await expect(row(page, 'late')).toBeVisible()
      await expect.poll(grew).toBe(1)
      await start(page, 'later')
      await expect(row(page, 'later')).toBeVisible()
      await page.getByTestId('grid-button').click()
      await expect(panel(page)).toHaveCount(0)
      await button(page).click()
      await expect(row(page, 'late')).toBeVisible()
      await settled(page)
      expect(await grew()).toBe(1)
    })

    test('the last session that is archived takes the panel along, which stays until it has closed', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await settled(page)
      await conversation(page).evaluate((el) => (el.dataset.before = 'yes'))
      const wide = (await conversation(page).boundingBox())!.width + (await panel(page).boundingBox())!.width
      await page.clock.install()
      await page.clock.pauseAt(new Date(Date.now() + 60_000))
      const shrank = await widthRuns(page)
      await page.evaluate(() => (window as unknown as AppWindow).__mock.emit({ type: 'session_deleted', sessionId: 'orc-child-alpha' }))
      await expect(panel(page)).toHaveAttribute('inert')
      await expect(row(page, 'alpha')).toHaveCount(1)
      await expect.poll(shrank).toBe(1)
      await expect.poll(() => panel(page).evaluate((el) => el.getBoundingClientRect().width)).toBe(0)
      await page.clock.runFor(200)
      await expect(panel(page)).toHaveCount(0)
      await expect(conversation(page)).toHaveAttribute('data-before', 'yes')
      expect((await conversation(page).boundingBox())!.width).toBe(wide)
    })

    test('a session that starts while the panel closes brings it back whole', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await settled(page)
      const width = (await panel(page).boundingBox())!.width
      await page.clock.install()
      await page.clock.pauseAt(new Date(Date.now() + 60_000))
      await page.evaluate(() => (window as unknown as AppWindow).__mock.emit({ type: 'session_deleted', sessionId: 'orc-child-alpha' }))
      await expect(panel(page)).toHaveAttribute('inert')
      await start(page, 'beta')
      await expect(panel(page)).not.toHaveAttribute('inert')
      await page.clock.runFor(500)
      await expect(row(page, 'beta')).toBeVisible()
      await expect(row(page, 'alpha')).toHaveCount(0)
      await expect.poll(async () => (await panel(page).boundingBox())!.width).toBe(width)
    })

    test('those of an earlier assistant stand below, under their heading', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await expect(page.getByTestId('assistant-sessions-earlier')).toHaveCount(0)
      await start(page, 'gamma', 'an earlier one')
      await expect(page.getByTestId('assistant-sessions-list').locator('li')).toHaveText([/alphaIdle$/, 'Started by an earlier assistant', /gammaIdle$/])
    })

    test('a press opens the conversation beside the same panel, and Back and the sidebar lead to the Assistant', async ({ page }) => {
      await assistantWith(page, 'alpha', 'beta')
      await panel(page).evaluate((el) => (el.dataset.before = 'yes'))
      const same = () => expect(panel(page)).toHaveAttribute('data-before', 'yes')
      for (const back of ['nav-back', 'assistant-button']) {
        await row(page, 'alpha').click()
        await expect.poll(() => focused(page)).toBe('orc-child-alpha')
        await expect(row(page, 'alpha')).toHaveAttribute('aria-current', 'page')
        await expect(row(page, 'beta')).not.toHaveAttribute('aria-current')
        await expect(button(page)).toHaveAttribute('aria-pressed', 'true')
        await expect(page.getByTestId('evidence-panel')).toHaveCount(0)
        await same()
        await page.getByTestId(back).click()
        await expect.poll(() => page.evaluate(() => (window as unknown as AppWindow).__store.getState().view)).toBe('assistant')
        await expect(row(page, 'alpha')).not.toHaveAttribute('aria-current')
        await same()
      }
    })

    test('the conversation keeps its place and its element while a session changes state, or starts, and after the panel folded', async ({ page }) => {
      await assistantWith(page, 'alpha', 'beta')
      await row(page, 'alpha').click()
      await expect.poll(() => focused(page)).toBe('orc-child-alpha')
      await conversation(page).evaluate((el) => (el.dataset.before = 'yes'))
      await settled(page)
      const box = await conversation(page).boundingBox()
      for (const [state, words] of [['working', 'Working'], ['waiting_approval', 'Awaiting approval'], ['idle', 'Idle']] as const) {
        await now(page, 'beta', state)
        await expect(row(page, 'beta')).toHaveText(new RegExp(`beta${words}$`))
        expect(await conversation(page).boundingBox(), state).toEqual(box)
      }
      await start(page, 'gamma')
      await expect(row(page, 'gamma')).toBeVisible()
      expect(await conversation(page).boundingBox()).toEqual(box)

      await page.getByTestId('assistant-sessions-close').click()
      await expect(rail(page)).toBeVisible()
      await page.getByTestId('assistant-sessions-open').click()
      await settled(page)
      await expect(conversation(page)).toHaveAttribute('data-before', 'yes')
      expect(await conversation(page).boundingBox()).toEqual(box)
    })

    test('it folds to a strip with its button or the keys, and remembers that apart from the evidence panel', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await page.getByTestId('assistant-sessions-close').click()
      await expect(rail(page)).toBeVisible()
      await expect(row(page, 'alpha')).toHaveCount(0)
      await expect.poll(() => saved(page)).toMatchObject({ assistantPanelOpen: false, panelOpen: true })

      const session = await newSession(page, 'consumer')
      await expect(page.getByTestId('evidence-panel')).toBeVisible()
      await page.keyboard.press('ControlOrMeta+Alt+b')
      await expect(page.getByTestId('evidence-rail')).toBeVisible()

      await button(page).click()
      await expect(rail(page)).toBeVisible()
      await page.keyboard.press('ControlOrMeta+Alt+b')
      await expect(panel(page)).toBeVisible()
      await page.getByTestId(`session-row-${session}`).click()
      await expect(page.getByTestId('evidence-rail')).toBeVisible()
      await expect.poll(() => saved(page)).toMatchObject({ assistantPanelOpen: true, panelOpen: false })
    })

    test('its width is dragged apart from the evidence panel', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await settled(page)
      const before = (await panel(page).boundingBox())!
      const handle = (await page.getByTestId('assistant-sessions-resize').boundingBox())!
      const [x, y] = [handle.x + handle.width / 2, handle.y + handle.height / 2]
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x - 40, y, { steps: 4 })
      await page.mouse.up()
      const dragged = Math.round(before.x + before.width - (x - 40))
      expect(dragged).toBeGreaterThan(before.width)
      await expect.poll(async () => (await panel(page).boundingBox())!.width).toBe(dragged)
      const evidence = await page.evaluate(() => (window as unknown as AppWindow).__store.getState().panelWidth)
      await expect.poll(() => saved(page)).toMatchObject({ assistantPanelWidth: dragged, panelWidth: evidence })
    })

    test('in a narrow window it slides over the conversation and leaves when a session is picked', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await page.setViewportSize({ width: 560, height: 800 })
      await expect(panel(page)).toHaveCount(0)
      await settled(page)
      const box = await conversation(page).boundingBox()
      await page.getByTestId('assistant-sessions-open').click()
      await expect(row(page, 'alpha')).toBeVisible()
      expect(await conversation(page).boundingBox()).toEqual(box)
      await settled(page)
      await row(page, 'alpha').click()
      await expect.poll(() => focused(page)).toBe('orc-child-alpha')
      await expect(panel(page)).toHaveCount(0)
      await expect(page.getByTestId('assistant-sessions-open')).toBeVisible()
    })

    test('in a narrow window the strip grows in with the first session and shrinks out with the last', async ({ page }) => {
      await assistantWith(page)
      await page.setViewportSize({ width: 560, height: 800 })
      await expect(page.getByTestId('sidebar')).toHaveAttribute('data-shown', 'false')
      const strip = page.getByTestId('assistant-sessions-rail-shell')
      const moved = await widthRuns(page, 'max-width', 'assistant-sessions-rail-shell')
      await start(page, 'alpha')
      await expect.poll(moved).toBe(1)
      await expect.poll(async () => (await strip.boundingBox())!.width).toBe(32)
      await page.evaluate(() => (window as unknown as AppWindow).__mock.emit({ type: 'session_deleted', sessionId: 'orc-child-alpha' }))
      await expect.poll(moved).toBe(2)
      await expect(strip).toHaveCount(0)
    })

    test('in a narrow window neither panel slides over by itself where the other one was left over', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await newSession(page, 'consumer')
      await page.setViewportSize({ width: 560, height: 800 })
      await page.getByTestId('evidence-open').click()
      await expect(page.getByTestId('evidence-panel')).toBeVisible()
      await page.evaluate(() => (window as unknown as AppWindow).__store.getState().focusSession('orc-child-alpha'))
      await expect(page.getByTestId('assistant-sessions-open')).toBeVisible()
      await expect(panel(page)).toHaveCount(0)
    })

    test('in a narrow window the panel that lost its last session comes back closed', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await page.setViewportSize({ width: 560, height: 800 })
      await page.getByTestId('assistant-sessions-open').click()
      await expect(panel(page)).toBeVisible()
      await page.evaluate(() => (window as unknown as AppWindow).__mock.emit({ type: 'session_deleted', sessionId: 'orc-child-alpha' }))
      await expect(page.getByTestId('assistant-sessions-open')).toHaveCount(0)
      await start(page, 'beta')
      await expect(page.getByTestId('assistant-sessions-open')).toBeVisible()
      await expect(panel(page)).toHaveCount(0)
    })

    test('its menu stops a session, and archiving keeps the dialog through the losses step', async ({ page }) => {
      await assistantWith(page, 'alpha', 'beta')
      await page.evaluate(() => {
        const { __mock: mock } = window as unknown as AppWindow
        mock.agents.archiveLosses = async () => ({ asks: [] })
        mock.agents.archiveIfAtRest = async () => ({ archived: false, asks: ['It owes the Assistant a report; it will not be told, and the report is dropped.'] })
      })
      await now(page, 'beta', 'working')
      await row(page, 'beta').click({ button: 'right' })
      await page.getByTestId('stop-session-orc-child-beta').click()
      await expect(row(page, 'beta')).not.toContainText('Working')

      await row(page, 'alpha').hover()
      await page.getByTestId('session-menu-orc-child-alpha').click()
      await expect(page.getByTestId('stop-session-orc-child-alpha')).toHaveCount(0)
      await page.getByTestId('delete-session-orc-child-alpha').click()
      await expect(page.getByTestId('confirm-delete')).toBeVisible()
      await expect(page.getByTestId('delete-losses')).toHaveCount(0)
      await page.getByTestId('confirm-delete-yes').click()
      await expect(page.getByTestId('delete-losses')).toContainText('owes the Assistant a report')
      await page.getByTestId('confirm-delete-yes').click()
      await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
      await expect(row(page, 'alpha')).toHaveCount(0)
      await expect(row(page, 'beta')).toBeVisible()
    })

    test('an archive question that went with its session does not come back with it', async ({ page }) => {
      await assistantWith(page, 'alpha', 'beta')
      await row(page, 'alpha').click({ button: 'right' })
      await page.getByTestId('delete-session-orc-child-alpha').click()
      await expect(page.getByTestId('confirm-delete')).toBeVisible()
      await page.evaluate(() => (window as unknown as AppWindow).__mock.emit({ type: 'session_deleted', sessionId: 'orc-child-alpha' }))
      await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
      await start(page, 'alpha')
      await expect(row(page, 'alpha')).toBeVisible()
      await nextFrames(page)
      await expect(page.getByTestId('confirm-delete')).toHaveCount(0)
    })

    test('at the smallest width and large text a long state leaves the name readable', async ({ page }) => {
      const name = 'alpha-with-a-name-that-is-much-longer-than-the-panel'
      await assistantWith(page, name)
      await page.evaluate(() => {
        const s = (window as unknown as AppWindow).__store.getState()
        s.setPrefs({ textSize: 1.25 })
        s.setAssistantPanelWidth(1)
      })
      await page.evaluate((id) => (window as unknown as AppWindow).__mock.emit({ type: 'background_tasks', sessionId: id, live: [{ id: 't', kind: 'shell', description: 'sleep 90', stopsWithTurn: false, stoppable: true }] }), `orc-child-${name}`)
      await expect(row(page, name)).toContainText('Waiting on background work')
      await settled(page)
      const [nameWidth, wanted] = await row(page, name).evaluate((el) => [el.querySelector('[data-name-and-note]')!.children[0]!.getBoundingClientRect().width, parseFloat(getComputedStyle(document.documentElement).fontSize) * 4])
      expect(nameWidth).toBeGreaterThanOrEqual(wanted - 1)
    })

    test('a session that waits for the person says so here and stands in the inbox', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await page.evaluate(() => (window as unknown as AppWindow).__mock.requestApproval('orc-child-alpha', { kind: 'command', command: 'ls', cwd: '/tmp/consumer' }, 'r1'))
      await expect(row(page, 'alpha')).toHaveText(/alphaAwaiting approval$/)
      await page.getByTestId('counter').click()
      await expect(page.getByTestId('mail-waiting-orc-child-alpha')).toBeVisible()
    })

    test('a row dragged to Grid stands there', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await row(page, 'alpha').dragTo(page.getByTestId('grid-button'))
      await expect(page.getByTestId('grid-panel-orc-child-alpha')).toBeVisible()
    })

    test('the palette folds the panel on screen by its name', async ({ page }) => {
      await assistantWith(page, 'alpha')
      const entry = page.getByTestId('palette-item-action').filter({ hasText: /(Sessions|Evidence) panel/ })
      await page.keyboard.press('ControlOrMeta+k')
      await page.getByTestId('palette-input').fill('panel')
      await expect(entry).toContainText('Sessions panel')
      await entry.click()
      await expect(rail(page)).toBeVisible()
      await newSession(page, 'consumer')
      await page.keyboard.press('ControlOrMeta+k')
      await page.getByTestId('palette-input').fill('panel')
      await expect(entry).toContainText('Evidence panel')
    })

    test('the sidebar drawn from the layout "centralu" lists none of them, and its Assistant row stays lit', async ({ page }) => {
      await assistantWith(page, 'alpha')
      await page.evaluate((text) => (window as unknown as AppWindow).__store.getState().setPrefs({ sidebarLayout: { now: text, before: null } }), LAYOUTS.centralu.text)
      await expect(page.getByTestId('drawn-sidebar')).toBeVisible()
      await row(page, 'alpha').click()
      await expect.poll(() => focused(page)).toBe('orc-child-alpha')
      await expect(button(page)).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('drawn-sidebar').getByText('alpha')).toHaveCount(0)
    })
  })
}
