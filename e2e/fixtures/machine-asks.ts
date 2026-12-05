import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

/**
 * A linked machine's switches in Settings → Machines that reach across, on screen against the mock: its own switch for this
 * computer's auto agents, and the card for an ask from one of its sessions, which the window still draws for a host of an
 * older build (the ask and its Settings switch went with ask_project, #2633; the card goes with the window's step). A
 * function, because it runs in Chromium and in WebKit: the desktop app is WKWebView.
 */

async function addMachine(page: Page, name: string): Promise<void> {
  const open = page.getByTestId('machines-add-open')
  if (await open.isVisible()) await open.click()
  await page.getByTestId('machines-add-name').fill(name)
  await page.getByTestId('machines-add-target').fill(`me@${name.toLowerCase().replace(/\s+/g, '-')}`)
  await page.getByTestId('machines-add-shell-posix').click()
  await page.getByTestId('machines-add-confirm').click()
  await expect(page.getByTestId('machines-add-form')).toHaveCount(0)
}

export function machineAsksTests(): void {
  // #1273 review: a machine with no window of its own has its "Allow auto from a linked computer" set from here
  test("each machine's own switch for this computer's auto agents is read and set here", async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    await page.getByTestId('open-settings').click()
    await page.getByTestId('settings-tab-machines').click()
    await addMachine(page, 'Ubuntu box')
    const sw = page.getByTestId('machine-hub-auto-ubuntu-box')
    await expect(sw).toBeChecked()
    await expect(page.getByTestId('machine-row-ubuntu-box')).toContainText('Let auto sessions here start agents under auto on Ubuntu box')
    await expect(page.getByTestId('machine-hub-auto-note-ubuntu-box')).toContainText('runs under auto too, without asking')
    await sw.uncheck()
    await expect(sw).not.toBeChecked()
    await expect.poll(() => page.evaluate(() => [...(window as any).__mock.hubAutoOff])).toEqual(['ubuntu-box'])
    await sw.check()
    await expect.poll(() => page.evaluate(() => [...(window as any).__mock.hubAutoOff])).toEqual([])
  })

  test('the card for an ask from a linked machine names the machine and the session there, and offers Allow and Deny', async ({ page }) => {
    await setup(page, ['/tmp/toolkit'])
    const asked = await newSession(page, 'toolkit')
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const toolkit = await page.evaluate(() => Object.values((window as any).__store.getState().projects as Record<string, { id: string; name: string }>).find((p) => p.name === 'toolkit')!.id)
    await page.evaluate(
      ([sid, pid]) =>
        (window as any).__mock.emit({
          type: 'approval_request',
          sessionId: sid,
          requestId: 'xm-1',
          detail: {
            kind: 'project_access',
            access: 'delegate',
            from: { id: 'ubuntu-box', name: 'api', machine: 'Ubuntu box', session: { id: 'w1', name: 'nightly' } },
            to: { id: pid, name: 'toolkit', trusted: true },
            session: { id: sid, name: 'Sprites' },
            text: 'export the sprites',
          },
        }),
      [asked, toolkit] as const,
    )
    const card = page.locator('[data-testid="approval-card"][data-kind="project_access"]')
    await expect(card).toBeVisible()
    await expect(card.getByTestId('approval-detail')).toHaveText('Let "nightly" in "api" on "Ubuntu box" ask "toolkit" / "Sprites" to export the sprites?')
    await expect(card).toContainText('A session on Ubuntu box wants to ask a project here')
    await expect(card.getByTestId('approval-from-machine')).toContainText('withdraw it in Settings → Machines')
    await expect(card.getByTestId('approve-allow')).toHaveText(/Allow(?! once)/)
    await expect(card.getByTestId('approve-always')).toHaveCount(0)
    // "a" (always) does nothing here: Allow is already remembered for the pair
    await page.keyboard.press('a')
    await expect(card).toBeVisible()
    await card.getByTestId('approve-allow').click()
    await expect
      .poll(() => page.evaluate(() => (window as any).__mock.approvalAnswers))
      .toEqual([{ sessionId: asked, requestId: 'xm-1', decision: 'allow' }])
  })
}
