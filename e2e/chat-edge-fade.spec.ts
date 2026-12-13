import { expect, test, type Page } from '@playwright/test'
import { newSession, seedLongChat, setup } from './fixtures/control.js'

const fades = (page: Page) =>
  page.evaluate(() => ({
    top: Number(getComputedStyle(document.querySelector('[data-testid=chat-fade-top]')!).opacity),
    bottom: Number(getComputedStyle(document.querySelector('[data-testid=chat-fade-bottom]')!).opacity),
  }))

const scrollTo = (page: Page, where: 'top' | 'middle' | 'end') =>
  page.getByTestId('chat-stream').evaluate((el, w) => {
    el.scrollTop = w === 'top' ? 0 : w === 'end' ? el.scrollHeight : (el.scrollHeight - el.clientHeight) / 2
  }, where)

const fadesAt = (page: Page, where: 'top' | 'middle' | 'end') =>
  expect.poll(async () => {
    await scrollTo(page, where)
    return fades(page)
  })

test('the top and bottom edges fade only where more conversation lies beyond them', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seedLongChat(page, sid)
  const stream = page.getByTestId('chat-stream')
  const box = (await stream.boundingBox())!

  await expect.poll(() => fades(page)).toEqual({ top: 1, bottom: 0 })

  await fadesAt(page, 'top').toEqual({ top: 0, bottom: 1 })

  await fadesAt(page, 'middle').toEqual({ top: 1, bottom: 1 })

  await fadesAt(page, 'end').toEqual({ top: 1, bottom: 0 })

  expect(await stream.boundingBox()).toEqual(box)
  const pointer = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid=chat-fade-top]')!).pointerEvents)
  expect(pointer).toBe('none')
})

test('the fade ramps with the distance from the top and lies under the pinned question', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seedLongChat(page, sid)
  await fadesAt(page, 'middle').toEqual({ top: 1, bottom: 1 })

  await expect(page.getByTestId('sticky-user')).toBeVisible()
  const z = await page.evaluate(() => {
    const level = (id: string) => Number(getComputedStyle(document.querySelector(`[data-testid=${id}]`)!).zIndex)
    return { banner: level('sticky-user'), top: level('chat-fade-top'), bottom: level('chat-fade-bottom') }
  })
  expect(z.banner).toBeGreaterThan(z.top)
  expect(z.banner).toBeGreaterThan(z.bottom)

  await fadesAt(page, 'top').toEqual({ top: 0, bottom: 1 })
  await expect
    .poll(async () => {
      await page.getByTestId('chat-stream').evaluate((el) => (el.scrollTop = 15))
      return (await fades(page)).top
    })
    .toBeCloseTo(0.5, 1)
})

test('the newest line is never faded while an answer streams in at the end', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const sid = await newSession(page, 'alpha')
  await seedLongChat(page, sid)
  await fadesAt(page, 'end').toEqual({ top: 1, bottom: 0 })
  await page.evaluate(() => {
    const seen: number[] = []
    ;(window as any).__bottomFade = seen
    new MutationObserver(() => seen.push(Number(getComputedStyle(document.querySelector('[data-testid=chat-fade-bottom]')!).opacity))).observe(
      document.querySelector('[data-testid=chat-fade-bottom]')!,
      { attributes: true },
    )
  })
  for (let i = 0; i < 12; i++) {
    await page.evaluate(
      ([s, n]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: s, role: 'assistant', text: `streamed line ${n}\n\n` }),
      [sid, i] as const,
    )
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
  }
  await expect(page.getByText('streamed line 11')).toBeVisible()
  await fadesAt(page, 'end').toEqual({ top: 1, bottom: 0 })
  expect(await page.evaluate(() => Math.max(0, ...((window as any).__bottomFade as number[])))).toBe(0)
})
