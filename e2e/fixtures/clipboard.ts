import type { Page } from '@playwright/test'

export async function grantClipboard(page: Page): Promise<void> {
  const engine = page.context().browser()?.browserType().name()
  await page.context().grantPermissions(engine === 'webkit' ? ['clipboard-read'] : ['clipboard-read', 'clipboard-write'])
}

export async function watchCopies(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.addEventListener('copy', (e) => {
      ;(window as any).__copied = { text: e.clipboardData?.getData('text/plain') ?? '', handled: e.defaultPrevented }
    })
  })
}

export async function pressCopy(page: Page): Promise<void> {
  const engine = page.context().browser()?.browserType().name()
  if (engine !== 'webkit' || process.platform !== 'linux') {
    await page.keyboard.press('ControlOrMeta+c')
    return
  }
  await page.evaluate(() => {
    const target = document.activeElement ?? document.body
    target.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, composed: true, clipboardData: new DataTransfer() }))
  })
}

export async function copied(page: Page): Promise<string> {
  const handle = await page.waitForFunction(() => {
    const c = (window as any).__copied
    ;(window as any).__copied = undefined
    return c
  })
  const c = (await handle.jsonValue()) as { text: string; handled: boolean }
  if (!c.handled) throw new Error('the page left this copy to the browser: nothing of its own went on the clipboard')
  return c.text
}
