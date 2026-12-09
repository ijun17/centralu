import { expect, test, type Page } from '@playwright/test'
import { startSession } from './new-session.js'
import { openMock } from './mock-page.js'

/**
 * Another project's app tools (#371 part A) — what a person sees and clicks: a project app's "Runs on this computer"
 * switch, and the card an earlier build's host raises for another project's app. Real UI on the mock platform; what a
 * session can find and attach is pinned by agent-host's tests against a real runtime. A function, run in Chromium
 * (app-access.spec.ts) and WebKit (app-access-webkit.spec.ts).
 */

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
  test('a project app runs on this computer until its switch in Settings → Apps is turned off (#1938): then it reads Off with why', async ({ page }) => {
    await openMock(page)
    const pid = await addProject(page, '/tmp/ops')
    await page.evaluate((l) => (window as any).__mock.setExternalApps(l), [app('counter', pid, { name: 'Counter', status: 'running' }), app('helper', null)])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-apps').click()

    const row = page.getByTestId(`external-app-${pid}/counter`)
    const line = row.getByTestId('external-app-runs-here')
    const box = line.getByRole('checkbox')
    await expect(line).toHaveText('Runs on this computer')
    // On while it runs here: the switch never reads on for an app that is off
    await expect(box).toBeChecked()
    await expect(row.getByTestId('external-app-status')).toHaveText('Running')
    // A user-folder app is a copy of nothing, so it has no switch
    await expect(page.getByTestId('external-app-_user/helper').getByTestId('external-app-runs-here')).toHaveCount(0)

    await box.uncheck()
    await expect(box).not.toBeChecked()
    await expect(row.getByTestId('external-app-status')).toHaveText('Off')
    await expect(row.getByTestId('external-app-reason')).toHaveText('It is turned off on this computer, so it does not start here. Turn it on in Settings → Apps.')
    await box.check()
    await expect(box).toBeChecked()
    await expect(row.getByTestId('external-app-status')).toHaveText('Stopped')
    // The reason folds away (design-system.md §9) rather than staying
    await expect(row.getByTestId('external-app-reason')).toBeHidden()
  })

  /*
   * The card an earlier build's host raises the first time a project uses another project's app (`project_access`, naming
   * the app): a newer host raises none, and the window still answers this one.
   */
  test("attaching another project's app asks once for the pair, naming the app, and 'a' answers always", async ({ page }) => {
    await openMock(page)
    const pid = await addProject(page, '/tmp/website')
    await page.getByTestId('trust-ask-yes-website').click()
    const sessionId = await newSession(page, 'website')
    // A new session's composer has the keyboard (#528); the card's letter keys answer from outside a field
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.evaluate(
      ([sid, from]) =>
        (window as any).__mock.requestApproval(
          sid,
          {
            kind: 'project_access',
            from: { id: from, name: 'website' },
            to: { id: 'p-ops', name: 'ops' },
            text: 'use its app Counter',
            app: { appId: 'counter', name: 'Counter' },
          },
          'xp-1',
        ),
      [sessionId, pid],
    )
    const card = page.getByTestId('approval-card')
    await expect(card).toHaveAttribute('data-kind', 'project_access')
    await expect(card.getByTestId('approval-detail')).toHaveText('Let "website" use the app "Counter" from "ops"?')
    await expect(card).toContainText("The app's tools attach to this session while it uses them.")
    await expect(card.getByTestId('approve-allow')).toBeVisible()
    await expect(card.getByTestId('approve-deny')).toBeVisible()
    await page.keyboard.press('a')
    await expect
      .poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers))
      .toEqual([{ sessionId, requestId: 'xp-1', decision: 'always' }])
    await expect(card).toHaveCount(0)
  })
}
