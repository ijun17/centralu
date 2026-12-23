import { expect, test, type Page } from '@playwright/test'
import { startSession } from './new-session.js'
import { openMock } from './mock-page.js'

type AppInfo = {
  appId: string
  projectId: string | null
  dir: string
  name: string | null
  version: string | null
  description: string | null
  home: string | null
  trusted: boolean
  status: string
  error: string | null
  warnings: string[]
  root?: boolean
  usedIn?: string[]
}

function app(appId: string, projectId: string | null, over: Partial<AppInfo> = {}): AppInfo {
  return {
    appId,
    projectId,
    dir: `/tmp/${projectId ?? 'user'}/.centralu/apps/${appId}`,
    name: `App ${appId}`,
    version: '0.1.0',
    description: null,
    home: 'home',
    trusted: true,
    status: 'stopped',
    error: null,
    warnings: [],
    ...over,
  }
}

async function addProject(page: Page, path: string): Promise<string> {
  await page.evaluate((p) => ((window as any).__mock.nextPickedDirectory = p), path)
  await page.getByTestId('add-project').click()
  await expect(page.getByTestId(`project-${path.split('/').pop()!}`)).toBeVisible()
  return page.evaluate(
    (p) => (Object.values((window as any).__store.getState().projects) as { id: string; path: string }[]).find((x) => x.path === p)!.id,
    path,
  )
}

async function newSession(page: Page, project: string): Promise<string> {
  await startSession(page, project)
  await expect(page.getByTestId('session-view')).toBeVisible()
  return page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
}

export function appAccessTests(): void {
  test('a mini app for every project shows the projects it is used in as chips: one leaves with a click, another comes from the menu, and with none it still runs until its switch is turned off (#2868, #3018)', async ({ page }) => {
    await openMock(page)
    const memory = await addProject(page, '/tmp/memory')
    const shop = await addProject(page, '/tmp/shop')
    await page.evaluate((l) => (window as any).__mock.setExternalApps(l), [app('memory', memory, { name: 'Memory', root: true, usedIn: [memory] })])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-apps').click()

    const row = page.getByTestId(`external-app-${memory}/memory`)
    const chip = (id: string) => row.getByTestId(`external-app-used-in-${id}`)
    await expect(chip(memory)).toHaveText('memory')
    await expect(chip(shop)).toHaveCount(0)
    const runs = row.getByTestId('external-app-runs-here').getByRole('checkbox')
    await expect(runs).toBeChecked()

    await row.getByTestId('external-app-used-in-add').click()
    await page.getByTestId(`external-app-used-in-add-${shop}`).click()
    await expect(chip(shop)).toHaveText('shop')
    await expect(row.getByTestId('external-app-used-in-add')).toHaveCount(0)

    await chip(memory).click()
    await expect(chip(memory)).toHaveCount(0)
    await expect(row.getByTestId('external-app-status')).not.toHaveText('Off')
    await chip(shop).click()
    await expect(row.getByTestId('external-app-used-in')).toContainText('no project')
    await expect(row.getByTestId('external-app-status')).toHaveText('Stopped')
    await expect(runs).toBeChecked()

    await row.getByTestId('external-app-used-in-add').click()
    await page.getByTestId(`external-app-used-in-add-${memory}`).click()
    await runs.uncheck()
    await expect(row.getByTestId('external-app-status')).toHaveText('Off')
    await expect(chip(memory)).toHaveText('memory')
  })

  test('a project app runs on this computer until its switch in Settings → Mini apps is turned off (#1938): then it reads Off with why', async ({ page }) => {
    await openMock(page)
    const pid = await addProject(page, '/tmp/ops')
    await page.evaluate((l) => (window as any).__mock.setExternalApps(l), [app('counter', pid, { name: 'Counter', status: 'running' })])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-apps').click()

    const row = page.getByTestId(`external-app-${pid}/counter`)
    const line = row.getByTestId('external-app-runs-here')
    const box = line.getByRole('checkbox')
    await expect(line).toHaveText('Runs on this computer')
    await expect(box).toBeChecked()
    await expect(row.getByTestId('external-app-status')).toHaveText('Running')

    await box.uncheck()
    await expect(box).not.toBeChecked()
    await expect(row.getByTestId('external-app-status')).toHaveText('Off')
    await expect(row.getByTestId('external-app-reason')).toHaveText('It is turned off on this computer, so it does not start here. Turn it on in Settings → Mini apps.')
    await box.check()
    await expect(box).toBeChecked()
    await expect(row.getByTestId('external-app-status')).toHaveText('Stopped')
    await expect(row.getByTestId('external-app-reason')).toBeHidden()
  })

  test("attaching another project's app asks once for the pair, naming the app, and 'a' answers always", async ({ page }) => {
    await openMock(page)
    const pid = await addProject(page, '/tmp/website')
    await page.getByTestId('trust-ask-yes-website').click()
    const sessionId = await newSession(page, 'website')
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.evaluate(
      ([sid, from]) =>
        (window as any).__mock.requestApproval(
          sid,
          {
            kind: 'project_access',
            from: { id: from, name: 'website' },
            to: { id: 'p-ops', name: 'ops' },
            text: 'use its mini app Counter',
            app: { appId: 'counter', name: 'Counter' },
          },
          'xp-1',
        ),
      [sessionId, pid],
    )
    const card = page.getByTestId('approval-card')
    await expect(card).toHaveAttribute('data-kind', 'project_access')
    await expect(card.getByTestId('approval-detail')).toHaveText('Let "website" use the mini app "Counter" from "ops"?')
    await expect(card).toContainText("The mini app's tools attach to this session while it uses them.")
    await expect(card.getByTestId('approve-allow')).toBeVisible()
    await expect(card.getByTestId('approve-deny')).toBeVisible()
    await page.keyboard.press('a')
    await expect
      .poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers))
      .toEqual([{ sessionId, requestId: 'xp-1', decision: 'always' }])
    await expect(card).toHaveCount(0)
  })
}
