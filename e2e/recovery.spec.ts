import { expect, test, type Page } from '@playwright/test'
import {
  RECOVERY_RELAY_PORT,
  Relay,
  freePort,
  hostCall,
  seedSession,
  startHost,
  storedUserLine,
  withStore,
  workspace,
  type RealHost,
} from './fixtures/real-host.js'

const PROJECT = 'p-recovery'
const SESSION = 's-recovery'

const connectionBanner = (page: Page) => page.getByTestId('connection')
const row = (page: Page) => page.getByTestId(`session-row-${SESSION}`)

test('the UI recovers from a dropped socket and from a host restart, re-reading what it missed', async ({ page }) => {
  test.setTimeout(120_000)
  const ws = workspace()
  withStore(ws.db, (store) => {
    store.projects.addProject({ id: PROJECT, path: ws.project, name: 'recovery' })
    seedSession(store, PROJECT, SESSION, 'alpha')
  })
  const port = await freePort()
  const relay = new Relay(() => port)
  let host!: RealHost
  try {
    host = await startHost(ws, port)
    await relay.listen(RECOVERY_RELAY_PORT)
    await page.goto('/')
    await expect(row(page)).toContainText('alpha')
    await expect(connectionBanner(page)).toHaveCount(0)
    await hostCall(port, 'sessions.rename', { sessionId: SESSION, name: 'beta' })
    await expect(row(page)).toContainText('beta')

    await test.step('a dropped socket: the host stays up, and what happened meanwhile arrives after reconnecting', async () => {
      relay.closed = true
      relay.drop()
      await expect(connectionBanner(page)).toBeVisible()
      await hostCall(port, 'sessions.rename', { sessionId: SESSION, name: 'gamma' })
      relay.closed = false
      await expect(connectionBanner(page)).toHaveCount(0, { timeout: 15_000 })
      await expect(row(page)).toContainText('gamma')
    })

    await row(page).click()
    await expect(page.getByTestId('session-view')).toBeVisible()

    await test.step('a host restart at the same address: a new lifetime, a resync, and the gap read from the store', async () => {
      const { currentSeq: oldWatermark } = await hostCall(port, 'sessions.list', {})
      relay.closed = true
      await host.kill('SIGKILL')
      await expect(connectionBanner(page)).toBeVisible()

      withStore(ws.db, (store) => storedUserLine(store, SESSION, 'written while the host was down'))
      host = await startHost(ws, port)
      let newWatermark = 0
      for (let i = 0; newWatermark <= oldWatermark + 2; i++) {
        await hostCall(port, 'sessions.rename', { sessionId: SESSION, name: `omega-${i}` })
        ;({ currentSeq: newWatermark } = await hostCall(port, 'sessions.list', {}))
      }
      await hostCall(port, 'sessions.rename', { sessionId: SESSION, name: 'omega' })

      relay.closed = false
      await expect(connectionBanner(page)).toHaveCount(0, { timeout: 15_000 })
      await expect(page.getByTestId('session-view')).toContainText('written while the host was down')
      await expect(row(page)).toContainText('omega')
    })
  } finally {
    await relay.close()
    if (host) await host.kill('SIGTERM')
    await ws.cleanup()
  }
})
