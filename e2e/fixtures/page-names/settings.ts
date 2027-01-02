import { expect } from '@playwright/test'
import { newSession, projectIdOf, setup } from '../control.js'
import type { Scene } from './scene.js'

export const settingsScene: Scene = async (page, look) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const session = await newSession(page, 'alpha', 'Check the links')
  await page.evaluate(
    async ([id, projectId]) => {
      const { __mock: mock, __store: store } = window as any
      mock.setExternalApps([{ appId: 'slider', projectId, dir: '/tmp/alpha/slider', name: 'Slider', version: '0.1.0', description: null, home: 'home', trusted: true, status: 'stopped', error: null, warnings: [] }])
      const laptop = { id: 'laptop', name: 'Laptop', status: 'connected', reach: { reachable: true }, sshTarget: 'laptop', shell: 'posix', autoReconnect: true }
      store.setState({ machines: { laptop } })
      await store.getState().setStarred(id, false)
      await store.getState().deleteSession(id)
    },
    [session, await projectIdOf(page, 'alpha')],
  )
  await page.getByTestId('open-settings').click()
  await expect(page.getByTestId('settings-panel')).toBeVisible()
  await look()
  for (const [tab, name] of [['apps', 'settings-app'], ['machines', 'settings-machine'], ['archive', 'settings-archived']] as const) {
    await page.getByTestId(`settings-tab-${tab}`).click()
    await expect(page.locator(name)).toBeVisible()
    await look()
  }
}
