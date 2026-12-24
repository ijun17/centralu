import { expect, test } from '@playwright/test'
import { agentSays, answer, pngOf } from './fixtures/reply-images.js'
import { newSession, setup } from './fixtures/project-screen.js'

test('a copied selection carries the bytes of an image in it, and the image on screen stays', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'the WebKit the tests run puts no HTML of a selection on the clipboard')
  await setup(page, ['/tmp/alpha'])
  const sid = await newSession(page, 'alpha')
  await answer(page, '/tmp/shot.png', { ok: true, mime: 'image/png', data: await pngOf(page, 24, 12) })
  await agentSays(page, sid, 'Before the picture.\n\n![Shot](/tmp/shot.png)\n\nAfter the picture.')
  const img = page.getByTestId('reply-image').locator('img')
  await expect(img).toBeVisible()
  const src = await img.getAttribute('src')

  await page.getByTestId('msg-assistant').evaluate((el) => {
    document.getSelection()!.selectAllChildren(el)
    window.addEventListener('paste', (e) => ((window as any).__pasted = e.clipboardData!.getData('text/html')))
  })
  await page.keyboard.press('ControlOrMeta+c')
  await expect(img).toHaveAttribute('src', src!)
  await page.getByTestId('prompt-input').click()
  await page.keyboard.press('ControlOrMeta+v')
  await expect.poll(() => page.evaluate(() => (window as any).__pasted)).toContain('After the picture.')
  const copied = await page.evaluate(async () => {
    const found = new DOMParser().parseFromString((window as any).__pasted, 'text/html').querySelector('img')!
    const again = new Image()
    again.src = found.src
    await again.decode()
    return { kind: found.src.slice(0, 10), width: again.naturalWidth }
  })
  expect(copied).toEqual({ kind: 'data:image', width: 24 })
})
