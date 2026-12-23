import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { APP_VERSION } from '../../packages/protocol/src/brand.js'
import { handledMethodName } from '../../packages/protocol/src/addon-names.js'
import { Relay } from './real-host.js'
import { LINKED_RELAY_PORT, MACHINE, restartRemote, startLinkedHost, startPair, type LinkedPair } from './linked-hosts.js'
import { hubCall } from './linked-hosts-scenarios.js'
import { dragRowToGrid } from './grid-apps.js'
import { screenshots } from './screenshots.js'

type Machine = { id: string; name: string; status: string }

async function machines(pair: LinkedPair): Promise<Machine[]> {
  return (await hubCall(pair.hub.port, 'machines.list', {})) as Machine[]
}

function watchCalls(page: Page): { method: string; params: Record<string, unknown> }[] {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  page.on('websocket', (ws) =>
    ws.on('framesent', (f) => {
      try {
        const frame = JSON.parse(String(f.payload)) as { kind?: string; method?: string; params?: Record<string, unknown> }
        if (frame.kind === 'rpc' && frame.method) calls.push({ method: handledMethodName(frame.method), params: frame.params ?? {} })
      } catch {}
    }),
  )
  return calls
}

async function addMachine(page: Page, name: string, target: string): Promise<void> {
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-machines').click()
  const open = page.getByTestId('machines-add-open')
  if (await open.isVisible()) await open.click()
  await page.getByTestId('machines-add-name').fill(name)
  await page.getByTestId('machines-add-target').fill(target)
  await page.getByTestId('machines-add-confirm').click()
  await expect(page.getByTestId('machines-add-form')).toHaveCount(0)
}

const listed = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="sidebar"] section[data-testid^="project-"]')].map((el) => el.getAttribute('data-testid')!.slice('project-'.length)),
  )

async function send(page: Page, text: string) {
  await page.getByTestId('prompt-input').fill(text)
  await page.getByTestId('prompt-input').press('Enter')
}

async function withPair(opts: Parameters<typeof startPair>[0], body: (pair: LinkedPair, relay: Relay) => Promise<void>): Promise<void> {
  const pair = await startPair(opts)
  const relay = new Relay(() => pair.hub.port)
  try {
    await relay.listen(LINKED_RELAY_PORT)
    await body(pair, relay)
  } catch (err) {
    console.log(`--- hub stderr ---\n${pair.hub.stderr()}\n--- remote stderr ---\n${pair.remote.stderr()}`)
    throw err
  } finally {
    await relay.close()
    await pair.cleanup()
  }
}

function appView(page: Page, key: string) {
  return page.getByTestId(`pinned-app-${key}`).getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()
}

export function linkedHostsUiTests(): void {
  test('one desktop notification per row of the Inbox as it arrives, from here and from a linked machine, and none on a reload, a reconnect or a finished turn (#2985)', async ({ page }) => {
    test.setTimeout(150_000)
    const raised: string[] = []
    await page.exposeFunction('__notified', (line: string) => void raised.push(line))
    await page.addInitScript(() => {
      class Recorded {
        static permission = 'granted'
        constructor(title: string, o: { body: string }) {
          ;(window as any).__notified(`${title}: ${o.body}`)
        }
      }
      Object.assign(window, { Notification: Recorded })
    })
    await withPair({ mail: true }, async (pair, relay) => {
      await expect.poll(async () => (await machines(pair))[0]?.status, { timeout: 20_000 }).toBe('connected')
      for (const port of [pair.hub.port, pair.remote.port]) await hubCall(port, 'prefs.set', { patch: { continueAfterLimit: false } })
      const projects = (await hubCall(pair.hub.port, 'projects.list', {})) as { id: string; name: string; path: string; machine?: string }[]
      const create = async (project: string, name: string) => {
        const p = projects.find((x) => x.name === project)!
        const { id } = (await hubCall(pair.hub.port, 'agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask', ...(p.machine ? { machine: p.machine } : {}) })) as { id: string }
        await hubCall(pair.hub.port, 'sessions.rename', { sessionId: id, name })
        return id
      }
      const say = (id: string, text: string) => hubCall(pair.hub.port, 'agents.send', { sessionId: id, text })
      const [near, broken, mailer, quiet, near2] = [await create('hub-project', 'Near'), await create('hub-project', 'Broken'), await create('hub-project', 'Mailer'), await create('hub-project', 'Quiet'), await create('hub-project', 'Near two')]
      const [far, far2] = [await create('remote-project', 'Far'), await create('remote-project', 'Far two')]
      const opened = async () => {
        await expect(page.getByTestId(`session-row-${far2}`)).toBeVisible()
        await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      }
      await page.goto('/')
      await opened()
      const said: string[] = []
      const next = async (line: string) => {
        said.push(line)
        await expect.poll(() => raised, { timeout: 15_000 }).toEqual(said)
      }

      await test.step('an approval here, and one on the machine', async () => {
        await say(near, 'please approve this')
        await next('Question from Centralu: Near asks for approval')
        await say(far, 'please approve this')
        await next('Question from Centralu: Far on Remote box asks for approval')
      })

      await test.step('a finished turn, a reload and a reconnect raise nothing', async () => {
        await say(quiet, 'hello')
        await expect.poll(async () => ((await hubCall(pair.hub.port, 'sessions.list', {})) as { id: string; state: string }[]).find((s) => s.id === quiet)?.state).toBe('waiting_input')
        await page.reload()
        await opened()
        await expect(page.getByTestId('count-waiting')).toHaveText('2')
        relay.drop()
        await hubCall(pair.hub.port, 'sessions.rename', { sessionId: quiet, name: 'Quiet again' })
        await expect(page.getByTestId(`session-row-${quiet}`)).toContainText('Quiet again', { timeout: 20_000 })
        expect(raised).toEqual(said)
      })

      await test.step('an error, with its text, and a mail', async () => {
        await say(broken, 'fail the turn')
        await next('Mail from Centralu: Broken stopped with an error: scripted failure')
        await say(mailer, 'mail the person')
        await next('Mail from Mailer: The parser is ported.')
      })

      await test.step('three sessions stopped by one cause are three rows and one notification', async () => {
        await say(near2, 'hit the usage limit')
        await expect.poll(() => raised.length, { timeout: 15_000 }).toBe(said.length + 1)
        expect(raised.at(-1)).toMatch(/^Mail from Centralu: Near two stopped at its usage limit/)
        await say(mailer, 'hit the usage limit')
        await say(far2, 'hit the usage limit')
        await expect(page.getByTestId('count-waiting')).toHaveText('6')
        await page.getByTestId('counter').click()
        await expect(page.getByTestId(`mail-waiting-text-${far2}`)).toContainText('Far two stopped at its usage limit')
        expect(raised).toHaveLength(said.length + 1)
      })
    })
  })

  test('another machine’s apps open here through the hub: a project app, one with its own origin, and a user-folder app', async ({ page }) => {
    test.setTimeout(150_000)
    await withPair({ apps: true }, async (pair) => {
      await expect.poll(async () => (await machines(pair))[0]?.status, { timeout: 20_000 }).toBe('connected')
      const calls = watchCalls(page)
      await page.goto('/')
      await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected')

      await test.step('a project add-on of the machine opens, from the hub’s own door, and its tool calls reach the machine', async () => {
        const key = `${MACHINE}.p-remote/board`
        await page.getByTestId(`app-row-${key}`).click()
        const view = appView(page, key)
        await expect(view.locator('#count')).toHaveText('0', { timeout: 30_000 })
        const src = (await page.getByTestId(`pinned-app-${key}`).getByTestId('app-frame-iframe').getAttribute('src'))!
        expect(src.startsWith(`http://127.0.0.1:${pair.hub.port}/`)).toBe(true)
        expect(src).toMatch(new RegExp(`/views/${MACHINE}\\.[A-Za-z0-9_-]{16,}/`))
        expect(src).not.toContain(`:${pair.remotePort}/`)
        await view.locator('#increment').click()
        await expect(view.locator('#count')).toHaveText('1')
        expect(calls.find((c) => c.method === 'apps.invoke')?.params).toMatchObject({ appId: 'board', projectId: `${MACHINE}.p-remote` })
      })

      await test.step('an add-on that asks for its own origin gets one of the hub’s per-app ports', async () => {
        const key = `${MACHINE}.p-remote/board-own`
        await page.getByTestId(`app-row-${key}`).click()
        await expect(appView(page, key).locator('#count')).toHaveText('0', { timeout: 30_000 })
        const inner = page.frames().find((f) => new RegExp(`/views/${MACHINE}\\.[A-Za-z0-9_-]{16,}/view$`).test(f.url()))
        expect(inner, 'the per-app origin document, served by the hub').toBeTruthy()
        const origin = Number(new URL(inner!.url()).port)
        expect(origin).toBeGreaterThanOrEqual(20000)
        expect(origin).toBeLessThanOrEqual(32767)
        expect([pair.hub.port, pair.remotePort]).not.toContain(origin)
      })

      await test.step('the machine’s user-folder add-on opens by its machine, apart from this computer’s add-on of the same id', async () => {
        await page.getByTestId(`app-row-${MACHINE}:_user/notes`).click()
        await expect(page.getByTestId(`pinned-app-${MACHINE}:_user/notes`).getByTestId('pinned-title')).toHaveText('Remote notes')
        await expect(appView(page, `${MACHINE}:_user/notes`).locator('#count')).toHaveText('0', { timeout: 30_000 })
        const openKey = expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
        expect(calls.filter((c) => c.method === 'apps.openView' && c.params.appId === 'notes').map((c) => c.params)).toEqual([
          { appId: 'notes', projectId: null, machine: MACHINE, lease: true, openKey },
        ])

        await page.getByTestId('app-row-_user/notes').click()
        await expect(page.getByTestId('pinned-app-_user/notes').getByTestId('pinned-title')).toHaveText('Hub notes')
        await expect(appView(page, '_user/notes').locator('#count')).toHaveText('0', { timeout: 30_000 })
        expect(calls.filter((c) => c.method === 'apps.openView' && c.params.appId === 'notes').map((c) => c.params)).toEqual([
          { appId: 'notes', projectId: null, machine: MACHINE, lease: true, openKey },
          { appId: 'notes', projectId: null, lease: true, openKey },
        ])
      })

      await test.step('each logical-open key recovers the original instance on its owning host', async () => {
        const opens = calls.filter((c) => c.method === 'apps.openView')
        expect(opens).toHaveLength(4)
        expect(new Set(opens.map((c) => c.params.openKey)).size).toBe(4)
        expect(calls.filter((c) => c.method === 'apps.recoverView')).toEqual([])
        for (const { params } of opens) {
          const { lease: _lease, ...query } = params
          const recovered = await hubCall(pair.hub.port, 'apps.recoverView', query) as { instanceId: string }
          const key = params.projectId ? `${params.projectId}/${params.appId}` : `${params.machine ? `${params.machine}:` : ''}_user/${params.appId}`
          const src = await page.getByTestId(`pinned-app-${key}`).getByTestId('app-frame-iframe').getAttribute('src')
          expect(src).toContain(`/views/${recovered.instanceId}/`)
        }
      })
    })
  })

  test('another machine’s user-folder app has its own panels: its runs and versions are that machine’s, not this computer’s', async ({ page }) => {
    test.setTimeout(150_000)
    await withPair({ apps: true }, async (pair) => {
      await expect.poll(async () => (await machines(pair))[0]?.status, { timeout: 20_000 }).toBe('connected')
      const calls = watchCalls(page)
      await page.goto('/')
      await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected')
      const theirs = `${MACHINE}:_user/notes`
      const tools = (key: string) => page.getByTestId(`pinned-app-${key}`).getByTestId('runs-panel').getByTestId('run-tool')

      await test.step('their notes: two calls from the view, and the Runs panel lists them from that machine', async () => {
        await page.getByTestId(`app-row-${theirs}`).click()
        const view = appView(page, theirs)
        await expect(view.locator('#count')).toHaveText('0', { timeout: 30_000 })
        await view.locator('#increment').click()
        await expect(view.locator('#count')).toHaveText('1')
        await view.locator('#increment').click()
        await expect(view.locator('#count')).toHaveText('2')
        await page.getByTestId(`pinned-app-${theirs}`).getByTestId('pinned-runs-toggle').click()
        await expect.poll(async () => (await tools(theirs).allTextContents()).filter((t) => t === 'increment').length).toBe(2)
        expect(calls.find((c) => c.method === 'apps.runs')?.params).toMatchObject({ appId: 'notes', projectId: null, machine: MACHINE })
      })

      await test.step('their Versions panel asks that machine', async () => {
        await page.getByTestId(`pinned-app-${theirs}`).getByTestId('pinned-versions-toggle').click()
        await expect(page.getByTestId(`pinned-app-${theirs}`).getByTestId('versions-panel')).toBeVisible()
        await expect(page.getByTestId('versions-error')).toHaveCount(0)
        await expect.poll(() => calls.find((c) => c.method === 'apps.versions')?.params).toMatchObject({ appId: 'notes', projectId: null, machine: MACHINE })
      })

      await test.step('this computer’s notes keeps its own runs: none of their calls', async () => {
        await page.getByTestId('app-row-_user/notes').click()
        await expect(appView(page, '_user/notes').locator('#count')).toHaveText('0', { timeout: 30_000 })
        await page.getByTestId('pinned-app-_user/notes').getByTestId('pinned-runs-toggle').click()
        await expect.poll(async () => (await tools('_user/notes').allTextContents()).length).toBeGreaterThan(0)
        expect((await tools('_user/notes').allTextContents()).filter((t) => t === 'increment')).toEqual([])
      })
    })
  })

  test('removing another machine’s user-folder app removes it there only: its views and panel go, this computer’s app of the same id stays', async ({ page }) => {
    test.setTimeout(150_000)
    await withPair({ apps: true }, async (pair) => {
      await expect.poll(async () => (await machines(pair))[0]?.status, { timeout: 20_000 }).toBe('connected')
      const calls = watchCalls(page)
      await page.goto('/')
      await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected')
      const theirs = `${MACHINE}:_user/notes`
      const theirFolder = join(pair.remoteSide.dir, 'data', 'apps', 'notes')
      const ourFolder = join(pair.hubSide.dir, 'data', 'apps', 'notes')
      const gridView = (key: string) =>
        page.getByTestId(`pinned-app-grid:${key}`).getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()

      await test.step('both notes stand on the grid and in their own pinned views', async () => {
        await page.getByTestId('grid-button').click()
        await expect(page.getByTestId('grid')).toBeVisible()
        await dragRowToGrid(page, page.getByTestId(`app-row-${theirs}`), 'padding')
        await expect(page.getByTestId(`grid-panel-app:${theirs}`)).toBeVisible()
        await dragRowToGrid(page, page.getByTestId('app-row-_user/notes'), { panel: `app:${theirs}`, side: 'after' })
        await expect(page.getByTestId('grid-panel-app:_user/notes')).toBeVisible()
        await expect(gridView('_user/notes').locator('#count')).toHaveText('0', { timeout: 30_000 })
        await page.getByTestId(`app-row-${theirs}`).click()
        await expect(appView(page, theirs).locator('#count')).toHaveText('0', { timeout: 30_000 })
        await page.getByTestId('app-row-_user/notes').click()
        await expect(appView(page, '_user/notes').locator('#count')).toHaveText('0', { timeout: 30_000 })
      })

      await test.step('Settings → Add-ons removes theirs, saying where', async () => {
        await page.getByTestId('open-settings').click()
        await page.getByTestId('settings-tab-apps').click()
        const row = page.getByTestId(`external-app-${theirs}`)
        await row.getByTestId('external-app-remove').click()
        await expect(row.getByTestId('external-app-remove-confirm')).toContainText('from Remote box')
        await row.getByTestId('external-app-remove-yes').click()
        await expect(row).toHaveCount(0, { timeout: 15_000 })
        expect(calls.filter((c) => c.method === 'apps.remove').map((c) => c.params)).toEqual([{ appId: 'notes', projectId: null, machine: MACHINE }])
        expect(existsSync(theirFolder)).toBe(false)
        expect(existsSync(ourFolder)).toBe(true)
        await expect(page.getByTestId('external-app-_user/notes')).toBeVisible()
        await page.keyboard.press('Escape')
      })

      await test.step('their views and panel go; this computer’s notes keeps its row, view and panel', async () => {
        await expect(page.getByTestId(`app-row-${theirs}`)).toHaveCount(0)
        await expect(page.getByTestId(`pinned-app-${theirs}`)).toHaveCount(0)
        await expect(page.getByTestId('app-row-_user/notes')).toBeVisible()
        await expect(appView(page, '_user/notes').locator('#count')).toHaveText('0')
        await page.getByTestId('grid-button').click()
        await expect(page.getByTestId('grid')).toBeVisible()
        await expect(page.getByTestId(`grid-panel-app:${theirs}`)).toHaveCount(0)
        await expect(page.getByTestId(`pinned-app-grid:${theirs}`)).toHaveCount(0)
        await expect(page.getByTestId('grid-panel-app:_user/notes')).toBeVisible()
        await expect(gridView('_user/notes').locator('#count')).toHaveText('0')
      })
    })
  })

  test('another machine’s apps stand on the grid: dragged there, each with its own view, kept by the hub across a reload', async ({ page }) => {
    test.setTimeout(150_000)
    await withPair({ apps: true }, async (pair) => {
      await expect.poll(async () => (await machines(pair))[0]?.status, { timeout: 20_000 }).toBe('connected')
      const calls = watchCalls(page)
      await page.goto('/')
      await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected')
      await page.getByTestId('grid-button').click()
      await expect(page.getByTestId('grid')).toBeVisible()
      const board = `${MACHINE}.p-remote/board`
      const theirNotes = `${MACHINE}:_user/notes`
      const gridView = (key: string) =>
        page.getByTestId(`pinned-app-grid:${key}`).getByTestId('app-frame-iframe').contentFrame().locator('iframe').contentFrame()

      await test.step('a project add-on of the machine, dropped on the empty grid, shows its view', async () => {
        await dragRowToGrid(page, page.getByTestId(`app-row-${board}`), 'padding')
        await expect(page.getByTestId(`grid-panel-app:${board}`)).toBeVisible()
        await expect
          .poll(() => hubCall(pair.hub.port, 'grid.get', { tagged: true }))
          .toEqual([{ kind: 'app', projectId: `${MACHINE}.p-remote`, appId: 'board' }])
        await expect(gridView(board).locator('#count')).toHaveText('0', { timeout: 30_000 })
      })

      await test.step('the machine’s user-folder add-on and this computer’s add-on of the same id are two panels', async () => {
        await dragRowToGrid(page, page.getByTestId(`app-row-${theirNotes}`), { panel: `app:${board}`, side: 'after' })
        await expect(page.getByTestId(`grid-panel-app:${theirNotes}`)).toBeVisible()
        await dragRowToGrid(page, page.getByTestId('app-row-_user/notes'), { panel: `app:${theirNotes}`, side: 'after' })
        await expect(page.getByTestId('grid-panel-app:_user/notes')).toBeVisible()
        await expect(gridView(theirNotes).locator('#count')).toHaveText('0', { timeout: 30_000 })
        await expect(gridView('_user/notes').locator('#count')).toHaveText('0', { timeout: 30_000 })
        await expect
          .poll(() => calls.filter((c) => c.method === 'apps.openView' && c.params.appId === 'notes').map((c) => c.params.machine ?? null).sort())
          .toEqual([MACHINE, null].sort())
      })

      await test.step('the hub keeps the panels, and a reload brings them back where they stood', async () => {
        const expected = [
          { kind: 'app', projectId: `${MACHINE}.p-remote`, appId: 'board' },
          { kind: 'app', projectId: null, appId: 'notes', machine: MACHINE },
          { kind: 'app', projectId: null, appId: 'notes' },
        ]
        await expect.poll(() => hubCall(pair.hub.port, 'grid.get', { tagged: true })).toEqual(expected)
        await page.reload()
        await expect(page.getByTestId('grid')).toBeVisible()
        await expect
          .poll(() =>
            page.evaluate(() =>
              [...document.querySelectorAll('[data-testid="grid"] [data-testid^="grid-panel-"]')].map((el) => el.getAttribute('data-testid')),
            ),
          )
          .toEqual([`grid-panel-app:${board}`, `grid-panel-app:${theirNotes}`, 'grid-panel-app:_user/notes'])
        await expect(gridView(theirNotes).locator('#count')).toHaveText('0', { timeout: 30_000 })
      })
    })
  })

  test('a machine added in Settings: its projects in the one list, a session created, sent to and approved on it', async ({ page }) => {
    test.setTimeout(120_000)
    await withPair({ link: false }, async (pair) => {
      const calls = watchCalls(page)
      await page.goto('/')
      await expect(page.getByTestId('project-hub-project')).toBeVisible()
      await expect(page.getByTestId('add-project')).not.toHaveAttribute('aria-haspopup', 'menu')

      await test.step('add the machine in Settings → Machines', async () => {
        await addMachine(page, 'Remote box', `direct:${pair.remotePort}`)
        await expect(page.getByTestId('machine-row-remote-box')).toHaveAttribute('data-status', 'connected', { timeout: 15_000 })
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('settings')).toHaveCount(0)
      })

      await test.step("one list (#734): the machine's project after this computer's, with the machine's badge and no header", async () => {
        await expect(page.getByTestId('project-machine-remote-project')).toHaveText('Remote box')
        await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected')
        await expect(page.getByTestId('project-machine-hub-project')).toHaveCount(0)
        await expect(page.locator('[data-testid^="machine-header-"]')).toHaveCount(0)
        expect(await listed(page)).toEqual(['hub-project', 'remote-project'])
      })

      await test.step('add a folder on the machine as a project, by its path there', async () => {
        const folder = join(pair.remoteSide.dir, 'second-project')
        mkdirSync(folder)
        await page.getByTestId('add-project').click()
        await page.getByTestId('add-project-on-remote-box').click()
        await expect(page.getByTestId('add-remote-project-dialog')).toContainText('Add a project · Remote box')
        await page.getByTestId('add-remote-project-path').fill(folder)
        await page.getByTestId('add-remote-project-confirm').click()
        await expect(page.getByTestId('project-machine-second-project')).toHaveText('Remote box')
        expect(calls.find((c) => c.method === 'projects.add')?.params).toEqual({ path: folder, machine: 'remote-box' })
      })

      await test.step("a machine's project dragged above this computer's (#734): the hub keeps the one order, across a reload", async () => {
        expect(await listed(page)).toEqual(['hub-project', 'remote-project', 'second-project'])
        await page.getByTestId('project-header-second-project').hover()
        await page.dragAndDrop('[data-testid="project-header-second-project"]', '[data-testid="project-hub-project"]', { targetPosition: { x: 10, y: 2 } })
        await expect.poll(() => listed(page)).toEqual(['second-project', 'hub-project', 'remote-project'])
        const order = async () => ((await hubCall(pair.hub.port, 'projects.list', {})) as { name: string }[]).map((p) => p.name)
        await expect.poll(order).toEqual(['second-project', 'hub-project', 'remote-project'])
        await page.reload()
        await expect(page.getByTestId('project-hub-project')).toBeVisible()
        await expect.poll(() => listed(page)).toEqual(['second-project', 'hub-project', 'remote-project'])
      })

      let id = ''
      await test.step('create a session there: New session asks that machine which agents it can run', async () => {
        await page.getByTestId('project-menu-remote-project').click()
        await page.getByTestId('new-session-remote-project').click()
        await expect.poll(() => calls.some((c) => c.method === 'agents.detect' && c.params.machine === 'remote-box')).toBe(true)
        await expect(page.getByTestId('new-session-dialog')).toHaveCount(0)
        await expect
          .poll(async () => ((await hubCall(pair.hub.port, 'sessions.list', {})) as { id: string; machine?: string }[]).filter((s) => s.machine === 'remote-box'))
          .toHaveLength(1)
        id = ((await hubCall(pair.hub.port, 'sessions.list', {})) as { id: string; machine?: string }[]).find((s) => s.machine === 'remote-box')!.id
        await expect(page.getByTestId('project-remote-project').getByTestId(`session-row-${id}`)).toBeVisible()
        await expect(page.getByTestId('session-machine')).toHaveText('Remote box')
      })

      await test.step('send, and the reply streams back', async () => {
        await send(page, 'hello there')
        await expect(page.getByTestId('chat-stream')).toContainText('echo: hello there')
      })

      await test.step('an approval waits in the inbox labelled with its machine, and is answered', async () => {
        await send(page, 'please approve this')
        await expect(page.getByTestId('approval-card')).toBeVisible()
        await page.getByTestId('counter').click()
        await expect(page.getByTestId(`mail-waiting-machine-${id}`)).toHaveText('Remote box')
        await page.getByTestId(`mail-waiting-${id}`).click()
        await page.getByTestId('pane-open-session').click()
        await expect(page.getByTestId('inbox')).toBeHidden()
        await page.getByTestId('approval-card').getByTestId('approve-allow').click()
        await expect(page.getByTestId('approval-card')).toBeHidden()
        await expect(page.getByTestId('chat-stream')).toContainText('approved')
      })
    })
  })

  test('a machine that goes away is dimmed and never woken, nor when it comes back (#2538)', async ({ page }) => {
    test.setTimeout(120_000)
    await withPair({}, async (pair) => {
      const connected = () => expect.poll(async () => (await machines(pair))[0]?.status, { timeout: 20_000 }).toBe('connected')
      await connected()
      const project = ((await hubCall(pair.hub.port, 'projects.list', {})) as { id: string; path: string; machine?: string }[]).find(
        (p) => p.machine === MACHINE,
      )!
      const create = async () =>
        (await hubCall(pair.hub.port, 'agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude' })) as { id: string }
      const dormant = await create()
      await pair.remote.kill('SIGKILL')
      await restartRemote(pair)
      await connected()
      const live = await create()
      const calls = watchCalls(page)
      await page.goto('/')
      await expect(page.getByTestId(`session-row-${live.id}`)).toBeVisible()
      await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected')

      await test.step('the machine stops: its rows stay, dimmed, and nothing wakes them, not even opening one', async () => {
        await pair.remote.kill('SIGKILL')
        await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'unreachable', { timeout: 15_000 })
        await expect(page.getByTestId('project-remote-project')).toHaveAttribute('data-away', 'true')
        await page.getByTestId(`session-row-${dormant.id}`).click()
        await expect(page.getByTestId('away-note')).toBeVisible()
        await page.getByTestId('prompt-input').focus()
        await page.waitForTimeout(1000)
        expect(calls.filter((c) => c.method === 'agents.resumeSession')).toEqual([])
      })

      await test.step('it comes back: the machine resyncs and wakes nothing, the session it held live included', async () => {
        await restartRemote(pair)
        await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected', { timeout: 20_000 })
        await expect(page.getByTestId('project-remote-project')).not.toHaveAttribute('data-away', 'true')
        await expect(page.getByTestId('away-note')).toHaveCount(0)
        await expect(page.getByTestId(`session-row-${live.id}`)).toBeVisible()
        await page.waitForTimeout(1000)
        expect(calls.filter((c) => c.method === 'agents.resumeSession')).toEqual([])
      })
    })
  })

  test('a project of a machine that is not connected is deleted from here: it leaves the list at once, stays gone when the hub starts again, and is deleted there when the machine is back (#2330)', async ({ page }) => {
    test.setTimeout(150_000)
    await withPair({}, async (pair) => {
      const connected = () => expect.poll(async () => (await machines(pair))[0]?.status, { timeout: 20_000 }).toBe('connected')
      await connected()
      const ids = async (port: number, method: 'projects.list' | 'sessions.list') => ((await hubCall(port, method, {})) as { id: string }[]).map((x) => x.id)
      const project = ((await hubCall(pair.hub.port, 'projects.list', {})) as { id: string; path: string; machine?: string }[]).find((p) => p.machine === MACHINE)!
      const session = (await hubCall(pair.hub.port, 'agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude' })) as { id: string }
      const scheme = async (themeMode: 'dark' | 'light') => void (await hubCall(pair.hub.port, 'prefs.set', { patch: { themeMode } }))
      const openDialog = async () => {
        await page.getByTestId('project-menu-remote-project').click()
        await page.getByTestId('delete-project-remote-project').click()
        await expect(page.getByTestId('delete-project-note')).toContainText('Its sessions go to Centralu’s session archive')
      }
      await page.goto('/')
      await expect(page.getByTestId(`session-row-${session.id}`)).toBeVisible()
      await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected')

      await test.step('while the machine is connected the dialog says nothing about when, and offers to move the folder to its Trash (#2874)', async () => {
        await openDialog()
        await expect(page.getByTestId('delete-project-away-note')).toHaveCount(0)
        const box = page.getByTestId('delete-project-files-toggle')
        await expect(box).toHaveText('Move the folder to the Trash on Remote box too')
        await expect(box.locator('input')).toBeEnabled()
        await expect(box.locator('input')).not.toBeChecked()
        await screenshots(page, 'linked-delete-box', undefined, scheme)
        await box.locator('input').check()
        await expect(page.getByTestId('delete-project-warning')).toContainText('The folder itself goes to the Trash on Remote box')
        await expect(page.getByTestId('delete-project-warning')).toContainText(pair.remoteSide.project)
        await expect(page.getByTestId('delete-project-confirm')).toHaveText('Delete and trash folder')
        await screenshots(page, 'linked-delete-ticked', undefined, scheme)
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('delete-project-dialog')).toHaveCount(0)
      })

      await test.step('the machine stops: the dialog says what happens now and what later, and the delete takes the project off the list', async () => {
        await pair.remote.kill('SIGKILL')
        await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'unreachable', { timeout: 15_000 })
        await openDialog()
        await expect(page.getByTestId('delete-project-away-note')).toHaveText(
          'Not connected to Remote box, so the project only leaves the list now. The rest happens on Remote box when it is connected again.',
        )
        await expect(page.getByTestId('delete-project-files-toggle').locator('input')).toBeDisabled()
        await expect(page.getByTestId('delete-project-files-toggle').locator('input')).not.toBeChecked()
        await expect(page.getByTestId('delete-project-files-away')).toHaveText('Remote box is not connected, so its folder can only stay.')
        await screenshots(page, 'linked-delete-away', undefined, scheme)
        await page.getByTestId('delete-project-name-input').fill('remote-project')
        await page.getByTestId('delete-project-confirm').click()
        await expect(page.getByTestId('delete-project-dialog')).toHaveCount(0)
        await expect(page.getByTestId('project-remote-project')).toHaveCount(0)
        await expect(page.getByTestId(`session-row-${session.id}`)).toHaveCount(0)
        expect(await listed(page)).toEqual(['hub-project'])
        expect(await ids(pair.hub.port, 'projects.list')).toEqual(['p-hub'])
        expect(await ids(pair.hub.port, 'sessions.list')).toEqual([])
      })

      await test.step('the hub starts again on its own store: the project is still not listed, here or in a window opened then', async () => {
        await pair.hub.kill()
        pair.hub = await startLinkedHost(pair.hubSide, pair.hub.port, { port: pair.remotePort })
        expect(await ids(pair.hub.port, 'projects.list')).toEqual(['p-hub'])
        expect(await ids(pair.hub.port, 'sessions.list')).toEqual([])
        await page.reload()
        await expect(page.getByTestId('project-hub-project')).toBeVisible()
        expect(await listed(page)).toEqual(['hub-project'])
      })

      await test.step('the machine is back: the project is deleted there, its session is in that machine’s archive, its folder stays', async () => {
        await restartRemote(pair)
        await connected()
        expect(await ids(pair.remotePort, 'projects.list')).toEqual([])
        const archive = (await hubCall(pair.remotePort, 'trash.list', {})) as { sessions: { id: string }[] }
        expect(archive.sessions.map((s) => s.id)).toEqual([session.id.slice(`${MACHINE}.`.length)])
        expect(existsSync(pair.remoteSide.project)).toBe(true)
        expect(await ids(pair.hub.port, 'projects.list')).toEqual(['p-hub'])
        expect(await ids(pair.hub.port, 'sessions.list')).toEqual([])
        expect(await listed(page)).toEqual(['hub-project'])
        expect(pair.hub.stderr()).toContain('[links] Remote box: deleted project "remote-project", as asked here while it was away')
      })
    })
  })

  test('a wake the link dropped under leaves no "Could not resume" note once the machine is back: its conversation is read again and nothing wakes it (#1840)', async ({ page }) => {
    test.skip(process.platform === 'win32', 'the link goes quiet by SIGSTOP to the machine, which Windows does not have')
    test.setTimeout(120_000)
    await withPair({}, async (pair) => {
      const connected = () => expect.poll(async () => (await machines(pair))[0]?.status, { timeout: 20_000 }).toBe('connected')
      await connected()
      const project = ((await hubCall(pair.hub.port, 'projects.list', {})) as { id: string; path: string; machine?: string }[]).find(
        (p) => p.machine === MACHINE,
      )!
      const dormant = (await hubCall(pair.hub.port, 'agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude' })) as { id: string }
      await pair.remote.kill('SIGKILL')
      await restartRemote(pair)
      await connected()
      const calls = watchCalls(page)
      await page.goto('/')
      await expect(page.getByTestId(`session-row-${dormant.id}`)).toBeVisible()
      const wakes = () => calls.filter((c) => c.method === 'agents.resumeSession' && c.params.sessionId === dormant.id)
      const reads = () => calls.filter((c) => c.method === 'messages.load' && c.params.sessionId === dormant.id).length

      await test.step('the wake is out when the link drops: the pane says the machine is away', async () => {
        pair.remote.child.kill('SIGSTOP')
        await page.getByTestId(`session-row-${dormant.id}`).click({ timeout: 5000 })
        await page.getByTestId('prompt-input').click({ timeout: 5000 })
        await expect.poll(() => wakes().length, { timeout: 10_000 }).toBe(1)
        await pair.remote.kill('SIGKILL')
        await expect(page.getByTestId('away-note')).toBeVisible({ timeout: 15_000 })
      })

      await test.step('the machine comes back: the note is gone, the conversation is read again, and nothing is woken', async () => {
        const readsBefore = reads()
        await restartRemote(pair)
        await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected', { timeout: 20_000 })
        await expect(page.getByTestId('dormant-note')).toHaveCount(0)
        await expect.poll(reads).toBeGreaterThan(readsBefore)
        await page.waitForTimeout(1000)
        expect(wakes()).toHaveLength(1)
      })
    })
  })

  test('versions that differ on one protocol: the machine connects, and the prompt offers to update the older one from here', async ({ page }) => {
    test.setTimeout(120_000)
    const newer = `99.0.0-${APP_VERSION.split('-')[1]?.split('.')[0] ?? 'beta'}.1`
    await withPair({ link: false, hubVersion: newer }, async (pair) => {
      await page.goto('/')
      await expect(page.getByTestId('project-hub-project')).toBeVisible()

      await test.step('another protocol: refused, with no way to connect anyway', async () => {
        await addMachine(page, 'Old protocol', `direct:${pair.remotePort}:protocol=999`)
        const row = page.getByTestId('machine-row-old-protocol')
        await expect(row).toHaveAttribute('data-status', 'versions_differ', { timeout: 15_000 })
        await expect(page.getByTestId('machine-versions-refused-old-protocol')).toBeVisible()
        await expect(page.getByTestId('machine-accept-versions-old-protocol')).toHaveCount(0)
        await page.getByTestId('machine-remove-old-protocol').click()
        await page.getByTestId('machine-remove-yes-old-protocol').click()
        await expect(row).toHaveCount(0)
      })

      await test.step('a machine that runs a command of its own: this computer cannot update it, so the prompt names the command', async () => {
        await page.getByTestId('machines-add-open').click()
        await page.getByTestId('machines-add-name').fill('Own command')
        await page.getByTestId('machines-add-target').fill(`direct:${pair.remotePort}`)
        await page.getByText('Command (optional)').click()
        await page.getByTestId('machines-add-command').fill('~/bin/centralu')
        await page.getByTestId('machines-add-confirm').click()
        const row = page.getByTestId('machine-row-own-command')
        await expect(row).toHaveAttribute('data-status', 'connected', { timeout: 15_000 })
        await expect(page.getByTestId('machine-versions-text-own-command')).toContainText(`older than this computer's ${newer}. Update it there, or keep it as it is`)
        await expect(page.getByTestId('machine-accept-versions-own-command')).toHaveCount(0)
        await expect(page.getByTestId('machine-update-command-own-command')).toHaveText(`npm i -g centralu@${newer}`)
        await expect(page.getByTestId('machine-update-remote-own-command')).toHaveCount(0)
        await page.getByTestId('machine-remove-own-command').click()
        await page.getByTestId('machine-remove-yes-own-command').click()
        await expect(row).toHaveCount(0)
      })

      await test.step('one protocol, an older machine: it is connected, and the prompt offers the update from here', async () => {
        await page.getByTestId('machines-add-open').click()
        await page.getByTestId('machines-add-name').fill('Remote box')
        await page.getByTestId('machines-add-target').fill(`direct:${pair.remotePort}`)
        await page.getByTestId('machines-add-confirm').click()
        await expect(page.getByTestId('machine-row-remote-box')).toHaveAttribute('data-status', 'connected', { timeout: 15_000 })
        await expect(page.getByTestId('machine-versions-text-remote-box')).toContainText(`older than this computer's ${newer}. Update it, or keep it as it is`)
        await expect(page.getByTestId('machine-update-command-remote-box')).toHaveCount(0)
        await expect(page.getByTestId('machine-update-remote-remote-box')).toHaveText(`Update Remote box to ${newer}`)
        await page.getByTestId('machine-update-remote-remote-box').click()
        await expect(page.getByTestId('machine-stop-text-remote-box')).toBeVisible()
        await page.getByTestId('machine-stop-confirm-remote-box').getByRole('button', { name: 'Cancel' }).click()
        await expect(page.getByTestId('machine-stop-confirm-remote-box')).toHaveCount(0)
        await expect(page.getByTestId('machine-update-remote-remote-box')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('project-machine-remote-project')).toHaveAttribute('data-status', 'connected')
      })

      await test.step('nothing waits for an answer: the machine\'s projects are listed, and its badge still leads back to the offer', async () => {
        await expect(page.getByTestId('project-remote-project')).toBeVisible()
        await page.getByTestId('project-machine-remote-project').click()
        await expect(page.getByTestId('machine-menu-remote-box')).toBeVisible()
        await page.getByTestId('machine-menu-settings-remote-box').click()
        await expect(page.getByTestId('settings-machines')).toBeVisible()
        await expect(page.getByTestId('machine-update-remote-remote-box')).toBeVisible()
        await expect(page.getByTestId('machine-accept-versions-remote-box')).toHaveCount(0)
      })
    })
  })
}
