import { expect, test, type Locator, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'
import { shownBytes } from './shown-bytes.js'

const SHOT = '/Users/me/Desktop/game/.test/run-7/origin-character-quality-grid.png'

export const pngOf = (page: Page, w: number, h: number) =>
  page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#777'
      ctx.fillRect(0, 0, w, h)
      const url = canvas.toDataURL('image/png')
      return url.slice(url.indexOf(',') + 1)
    },
    [w, h] as const,
  )

export const answer = (page: Page, path: string, value: unknown) =>
  page.evaluate(([p, v]) => (window as any).__mock.messageImages.set(p, v), [path, value] as const)

export const agentSays = (page: Page, sessionId: string, text: string) =>
  page.evaluate(
    ([sid, t]) => (window as any).__mock.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: t }),
    [sessionId, text] as const,
  )

const LONG = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of the reply.`).join('\n\n')

const drawn = async (img: Locator) => (await img.count()) > 0 && img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)

const scrollChat = (page: Page, to: 'top' | 'bottom') =>
  page.getByTestId('chat-stream').evaluate((el, to) => void (el.scrollTop = to === 'top' ? 0 : el.scrollHeight), to)

const drawnAtTop = (page: Page, img: Locator) =>
  expect
    .poll(async () => {
      await scrollChat(page, 'top')
      return drawn(img)
    })
    .toBe(400)

async function startRows(page: Page, sessionId: string): Promise<void> {
  await page.evaluate((sid) => {
    for (let i = 0; i < 40; i++) {
      ;(window as any).__mock.emit({ type: 'user_message', sessionId: sid, seq: 9000 + 2 * i, text: `Question ${i + 1}` })
      ;(window as any).__mock.emit({ type: 'message_delta', sessionId: sid, role: 'assistant', text: `Answer ${i + 1}\n\nwith a second line` })
    }
  }, sessionId)
}

const framesOnReturn = (page: Page) =>
  page.getByTestId('chat-stream').evaluate(async (el) => {
    const frames: { drawn: boolean; height: number }[] = []
    for (let i = 0; i < 40; i++) {
      el.scrollTop = 0
      await new Promise(requestAnimationFrame)
      const box = el.querySelector('[data-testid="reply-image"]')
      const img = box?.querySelector('img')
      if (box) frames.push({ drawn: !!img?.complete && img.naturalWidth > 0, height: box.getBoundingClientRect().height })
    }
    return frames
  })

export function replyImageTests(): void {
  test.describe('a local image in an agent reply', () => {
    test('is drawn from the bytes the host sends, never from the path, and zooms on click', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      const b64 = await pngOf(page, 24, 12)
      await answer(page, SHOT, { ok: true, mime: 'image/png', data: b64, file: SHOT })

      await agentSays(page, sid, `The comparison:\n\n![Origin comparison](${SHOT})\n\nLeft is the old origin.`)

      const shown = page.getByTestId('reply-image')
      const img = shown.locator('img')
      await expect(img).toBeVisible()
      expect(await shownBytes(img)).toBe(b64)
      await expect(img).toHaveAttribute('alt', 'Origin comparison')
      expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(24)
      await expect(page.getByTestId('msg-assistant').locator(`img[src="${SHOT}"]`)).toHaveCount(0)
      expect(await page.evaluate(() => (window as any).__mock.messageImageCalls)).toEqual([{ sessionId: sid, path: SHOT }])

      await img.click()
      await expect(page.getByTestId('image-lightbox')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('image-lightbox')).toHaveCount(0)
    })

    test('a path written with spaces or non-Latin letters is asked for as the reply wrote it', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      const path = '/Users/me/스크린샷 모음/첫 화면.png'
      await answer(page, path, { ok: true, mime: 'image/png', data: await pngOf(page, 8, 8) })
      await agentSays(page, sid, `![first](<${path}>)`)
      await expect(page.getByTestId('reply-image').locator('img')).toBeVisible()
      expect(await page.evaluate(() => (window as any).__mock.messageImageCalls)).toEqual([{ sessionId: sid, path }])
    })

    test('a refused one shows its alt text, its path and the reason in a box, and reveals the file', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      await answer(page, SHOT, {
        ok: false,
        reason: 'too_large',
        message: 'The image is 14.2 MB; a reply shows images up to 10.0 MB',
        file: SHOT,
      })
      await agentSays(page, sid, `![Origin comparison](${SHOT})`)

      const box = page.getByTestId('reply-image-refused')
      await expect(box).toBeVisible()
      await expect(box).toHaveAttribute('data-reason', 'too_large')
      await expect(box).toContainText('Origin comparison')
      await expect(box.getByTestId('reply-image-path')).toHaveText(SHOT)
      await expect(box.getByTestId('reply-image-reason')).toHaveText('The image is 14.2 MB; a reply shows images up to 10.0 MB')
      await expect(page.getByTestId('msg-assistant').locator('img')).toHaveCount(0)

      await box.getByTestId('reply-image-reveal').click()
      await expect.poll(() => page.evaluate(() => (window as any).__mock.revealedImages)).toEqual([SHOT])
    })

    test('a path no reply named, or one that is not there, has no reveal: there is no file to show', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      await answer(page, '/etc/a.png', { ok: false, reason: 'not_mentioned', message: 'No reply in this session names this path, so it is not read' })
      await agentSays(page, sid, '![a](/etc/a.png) and ![b](/tmp/gone.png)')

      const boxes = page.getByTestId('reply-image-refused')
      await expect(boxes).toHaveCount(2)
      await expect(boxes.nth(0)).toHaveAttribute('data-reason', 'not_mentioned')
      await expect(boxes.nth(1)).toHaveAttribute('data-reason', 'not_found')
      await expect(boxes.nth(1).getByTestId('reply-image-reason')).toHaveText('There is no file at /tmp/gone.png')
      await expect(page.getByTestId('reply-image-reveal')).toHaveCount(0)
    })

    test('a refused image of a session on another machine offers no reveal on this computer', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      await page.evaluate((id) => {
        const store = (window as any).__store
        store.setState((s: any) => ({ sessions: { ...s.sessions, [id]: { ...s.sessions[id], machine: 'studio' } } }))
      }, sid)
      await answer(page, SHOT, { ok: false, reason: 'not_an_image', message: 'Not a PNG, JPEG, GIF or WebP image', file: SHOT })
      await agentSays(page, sid, `![x](${SHOT})`)
      await expect(page.getByTestId('reply-image-refused')).toHaveAttribute('data-reason', 'not_an_image')
      await expect(page.getByTestId('reply-image-reveal')).toHaveCount(0)
    })

    test('an image scrolled away and back is there in its first frame, as tall as before', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      await answer(page, SHOT, { ok: true, mime: 'image/png', data: await pngOf(page, 400, 200) })
      await agentSays(page, sid, `![Origin comparison](${SHOT})\n\n${LONG}`)
      const img = page.getByTestId('reply-image').locator('img')
      await drawnAtTop(page, img)
      const height = await page.getByTestId('reply-image').evaluate((el) => el.getBoundingClientRect().height)

      await startRows(page, sid)
      await scrollChat(page, 'bottom')
      await expect(img).toHaveCount(0)
      const frames = await framesOnReturn(page)
      expect(frames.length).toBeGreaterThan(0)
      expect(frames.filter((f) => !f.drawn || f.height !== height)).toEqual([])
      expect(await page.evaluate(() => (window as any).__mock.messageImageCalls.length)).toBe(1)
    })

    test('an image let go to make room keeps its place while it is read again', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      const png = await pngOf(page, 400, 200)
      await answer(page, SHOT, { ok: true, mime: 'image/png', data: png })
      await agentSays(page, sid, `![Origin comparison](${SHOT})\n\n${LONG}`)
      const shown = page.getByTestId('reply-image').filter({ has: page.locator(`xpath=self::*[@data-path="${SHOT}"]`) })
      await drawnAtTop(page, shown.locator('img'))
      const height = await shown.evaluate((el) => el.getBoundingClientRect().height)

      await startRows(page, sid)
      const big = Array.from({ length: 6 }, (_, i) => `/tmp/big-${i}.png`)
      await page.evaluate(
        ([paths, b64]) => {
          const head = atob(b64)
          const data = btoa(head + '\0'.repeat(6 * 1024 * 1024))
          for (const p of paths) (window as any).__mock.messageImages.set(p, { ok: true, mime: 'image/png', data })
        },
        [big, png] as const,
      )
      await agentSays(page, sid, big.map((p) => `![big](${p})`).join('\n\n'))
      await scrollChat(page, 'bottom')
      await expect(shown).toHaveCount(0)
      for (const p of big) {
        await expect
          .poll(async () => {
            await scrollChat(page, 'bottom')
            return page.evaluate((path) => (window as any).__mock.messageImageCalls.some((c: any) => c.path === path), p)
          })
          .toBe(true)
      }

      await page.evaluate(() => {
        const messages = (window as any).__store.getState().platform.messages
        const image = messages.image.bind(messages)
        messages.image = (q: unknown) => new Promise((done) => ((window as any).__let = () => done(image(q))))
      })
      await scrollChat(page, 'top')
      await expect(shown.getByTestId('image-waiting')).toBeVisible()
      expect(await shown.evaluate((el) => el.getBoundingClientRect().height)).toBe(height)
      await page.waitForFunction(() => '__let' in window)
      await page.evaluate(() => (window as any).__let())
      await drawnAtTop(page, shown.locator('img'))
      expect(await shown.evaluate((el) => el.getBoundingClientRect().height)).toBe(height)
    })

    test('an image is read before it scrolls into view, not once it is there', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      await answer(page, SHOT, { ok: true, mime: 'image/png', data: await pngOf(page, 400, 200) })
      await agentSays(page, sid, `${LONG}\n\n![Origin comparison](${SHOT})\n\n${LONG}\n\n${LONG}`)
      const box = page.getByTestId('reply-image')
      const asked = () => page.evaluate(() => (window as any).__mock.messageImageCalls.length)
      const below = (px: number) =>
        box.evaluate((el, px) => {
          const chat = el.closest('[data-testid="chat-stream"]')!
          chat.scrollTop += el.getBoundingClientRect().top - chat.getBoundingClientRect().bottom - px
          return Math.round(el.getBoundingClientRect().top - chat.getBoundingClientRect().bottom)
        }, px)
      const offBy = async (px: number) => Math.abs((await below(px)) - px)
      await expect.poll(() => offBy(900)).toBeLessThanOrEqual(1)
      expect(await asked()).toBe(0)
      await below(200)
      await expect.poll(asked).toBe(1)
      expect(await offBy(200)).toBeLessThanOrEqual(1)
    })

    test('an image of a computer that is not reachable says so, and is read again when the link is back', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      const link = (status: string) =>
        page.evaluate(
          ([id, status]) => {
            const store = (window as any).__store
            store.setState((s: any) => ({
              sessions: { ...s.sessions, [id]: { ...s.sessions[id], machine: 'studio' } },
              machines: { ...s.machines, studio: { id: 'studio', name: 'Studio', status, reach: { reachable: status === 'connected' } } },
            }))
          },
          [sid, status] as const,
        )
      await link('unreachable')
      await answer(page, SHOT, { ok: true, mime: 'image/png', data: await pngOf(page, 24, 12) })
      await page.evaluate(() => {
        const messages = (window as any).__store.getState().platform.messages
        const image = messages.image.bind(messages)
        messages.image = async (q: unknown) => {
          if ((window as any).__store.getState().machines.studio.status !== 'connected') throw new Error('Studio is not reachable right now')
          return image(q)
        }
      })
      await agentSays(page, sid, `![Origin comparison](${SHOT})`)
      await expect(page.getByTestId('reply-image-reason')).toHaveText('Could not ask for this image: Studio is not reachable right now')

      await link('connected')
      await expect.poll(() => drawn(page.getByTestId('reply-image').locator('img'))).toBe(24)
      await expect(page.getByTestId('reply-image-refused')).toHaveCount(0)
    })

    test('an image named before its file was there is asked for again by the next reply that names it', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      await agentSays(page, sid, `I will write ![shot](${SHOT})`)
      await expect(page.getByTestId('reply-image-refused')).toHaveAttribute('data-reason', 'not_found')
      await answer(page, SHOT, { ok: true, mime: 'image/png', data: await pngOf(page, 24, 12) })
      await page.evaluate((id) => (window as any).__mock.emit({ type: 'user_message', sessionId: id, seq: 9000, text: 'Go on' }), sid)
      await agentSays(page, sid, `Here it is: ![shot](${SHOT})`)
      const boxes = page.getByTestId('reply-image').locator('img')
      await expect(boxes).toHaveCount(2)
      await expect.poll(() => drawn(boxes.last())).toBe(24)
    })

    test('a web image stays an ordinary img, as before', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const sid = await newSession(page, 'alpha')
      await agentSays(page, sid, '![logo](https://example.invalid/logo.png)')
      await expect(page.getByTestId('msg-assistant').locator('img[src="https://example.invalid/logo.png"]')).toHaveCount(1)
      expect(await page.evaluate(() => (window as any).__mock.messageImageCalls)).toEqual([])
    })
  })
}
