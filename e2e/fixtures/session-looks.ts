import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, test, type Page, type PageScreenshotOptions } from '@playwright/test'
import { addSessionPanels, newSession, setup } from './project-screen.js'
import { screenshots, useScheme } from './screenshots.js'

type Look = 'finished' | 'working' | 'stopped' | 'waiting'

const CASES: { name: string; look: Look; patch: Record<string, unknown>; approval?: true }[] = [
  { name: 'idle', look: 'finished', patch: { state: 'idle' } },
  { name: 'a finished turn (waiting_input)', look: 'finished', patch: { state: 'waiting_input' } },
  { name: 'working', look: 'working', patch: { state: 'working' } },
  { name: 'error', look: 'stopped', patch: { state: 'error' } },
  { name: 'an unread usage limit', look: 'stopped', patch: { state: 'limited', lastSeq: 5, lastReadSeq: 0, interruption: { reason: 'limit', at: 1 } } },
  { name: 'a read usage limit', look: 'finished', patch: { state: 'limited', lastSeq: 5, lastReadSeq: 5, interruption: { reason: 'limit', at: 1 } } },
  { name: 'a read network failure', look: 'finished', patch: { state: 'error', lastSeq: 5, lastReadSeq: 5, interruption: { reason: 'network', at: 1 } } },
  { name: 'an unread interruption', look: 'stopped', patch: { state: 'waiting_input', lastSeq: 5, lastReadSeq: 0, interruption: { reason: 'quit', at: 1 } } },
  { name: 'a read interruption', look: 'finished', patch: { state: 'waiting_input', lastSeq: 5, lastReadSeq: 5, interruption: { reason: 'quit', at: 1 } } },
  { name: 'waiting_approval', look: 'waiting', patch: { state: 'waiting_approval' }, approval: true },
  { name: 'an open question', look: 'waiting', patch: { state: 'idle', pendingQuestions: [{ requestId: 'q-look', questions: [] }] } },
]

const LOOKS: Record<
  Look,
  { width: string; style: string; panelStyle: string; line: 'signal' | 'muted' | 'faint-line'; chip: 'floor' | 'selected' }
> = {
  finished: { width: '1px', style: 'solid', panelStyle: 'solid', line: 'faint-line', chip: 'floor' },
  working: { width: '2px', style: 'solid', panelStyle: 'solid', line: 'muted', chip: 'floor' },
  stopped: { width: '2px', style: 'dashed', panelStyle: 'dashed', line: 'signal', chip: 'selected' },
  waiting: { width: '2px', style: 'solid', panelStyle: 'solid', line: 'signal', chip: 'selected' },
}

function token(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => {
    const probe = document.createElement('i')
    probe.style.color = `var(${n})`
    document.body.append(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    return c
  }, name)
}

async function colours(page: Page) {
  return {
    signal: await token(page, '--color-ink-signal'),
    muted: await token(page, '--color-ink-muted'),
    'faint-line': await token(page, '--color-line-strong'),
    clear: 'rgba(0, 0, 0, 0)',
    floor: await token(page, '--color-surface-floor'),
    selected: await token(page, '--color-surface-selected'),
    markWaiting: await token(page, '--color-mark-waiting'),
    lineStrong: await token(page, '--color-line-strong'),
  }
}

async function patchSession(page: Page, id: string, patch: Record<string, unknown>) {
  await page.evaluate(
    ([sid, p]) => {
      const store = (window as any).__store
      store.setState((s: any) => {
        const { interruption: _i, ...rest } = s.sessions[sid]
        return { sessions: { ...s.sessions, [sid]: { ...rest, state: 'idle', pendingQuestions: [], ...(p as object) } } }
      })
    },
    [id, patch] as const,
  )
}

async function expectStill(el: ReturnType<Page['locator']>) {
  const running = await el.evaluate(
    (node) => node.getAnimations({ subtree: true }).filter((a) => a.playState === 'running' && (a.effect as KeyframeEffect).target === node).length,
  )
  expect(running).toBe(0)
}

export function sessionLookTests() {
  for (const scheme of ['dark', 'light'] as const) {
    test.describe(`${scheme} preset`, () => {
      test('the sidebar mark wears one of the four looks for every state', async ({ page }) => {
        await setup(page, ['/tmp/alpha'])
        await useScheme(page, scheme)
        const id = await newSession(page, 'alpha')
        const c = await colours(page)
        const mark = page.getByTestId(`session-row-${id}`).locator('[data-testid^="tool-mark-"][data-state]')
        const chip = mark.locator('> span')

        for (const { name, look, patch, approval } of CASES) {
          await patchSession(page, id, patch)
          const want = LOOKS[look]
          await expect(mark, name).toHaveAttribute('data-look', look)
          await expect(mark, name).toHaveCSS('background-color', c.clear)
          await expect(mark, name).toHaveCSS('border-top-width', '0px')
          await expect(chip, name).toHaveCSS('border-top-width', want.width)
          await expect(chip, name).toHaveCSS('border-top-style', want.style)
          await expect(chip, name).toHaveCSS('border-top-color', c[want.line])
          await expect(chip, name).toHaveCSS('background-color', approval ? c.markWaiting : c[want.chip])
          if (approval) await expect(chip, name).toHaveCSS('color', c.signal)
          await expectStill(mark)
        }
      })

      test('the mark keeps its size in every look, and the tooltip still names the exact state', async ({ page }) => {
        await setup(page, ['/tmp/alpha'])
        await useScheme(page, scheme)
        const id = await newSession(page, 'alpha')
        const mark = page.getByTestId(`session-row-${id}`).locator('[data-testid^="tool-mark-"][data-state]')
        const sizes = new Set<string>()
        for (const { patch } of CASES) {
          await patchSession(page, id, patch)
          const box = await mark.boundingBox()
          sizes.add(`${box!.width}x${box!.height}`)
        }
        expect([...sizes]).toHaveLength(1)

        await patchSession(page, id, { state: 'error' })
        await expect(mark).toHaveAttribute('aria-label', /Error/)
        await patchSession(page, id, { state: 'waiting_approval' })
        await expect(mark).toHaveAttribute('aria-label', /approval/i)
      })

      test('a grid panel wears the same four looks as its mark', async ({ page }) => {
        await setup(page, ['/tmp/alpha'])
        await useScheme(page, scheme)
        const id = await newSession(page, 'alpha')
        await page.evaluate((sid) => (window as any).__store.getState().setGridPanels([{ kind: 'session', sessionId: sid }]), id)
        await page.getByTestId('grid-button').click()
        const panel = page.getByTestId(`grid-panel-${id}`)
        await expect(panel).toBeVisible()
        const c = await colours(page)
        const panelLine = (look: Look, tokens: Awaited<ReturnType<typeof colours>>) => {
          if (scheme === 'light' && look === 'finished') return 'rgb(212, 212, 212)'
          if (scheme === 'light' && look === 'working') return 'rgb(158, 158, 158)'
          return tokens[look === 'finished' ? 'lineStrong' : LOOKS[look].line]
        }

        for (const { name, look, patch } of CASES) {
          await patchSession(page, id, patch)
          const want = LOOKS[look]
          await expect(panel, name).toHaveAttribute('data-look', look)
          for (const side of ['top', 'right', 'bottom', 'left']) {
            await expect(panel, `${name}: ${side}`).toHaveCSS(`border-${side}-width`, '1px')
            await expect(panel, `${name}: ${side}`).toHaveCSS(`border-${side}-style`, want.panelStyle)
            await expect(panel, `${name}: ${side}`).toHaveCSS(`border-${side}-color`, panelLine(look, c))
          }
          await expect(panel.getByTestId('pane-header'), name).toHaveCSS('background-color', c.clear)
          await expectStill(panel)
        }
      })

      test('the panel of a project screen wears the look too', async ({ page }) => {
        await setup(page, ['/tmp/alpha'])
        await useScheme(page, scheme)
        const id = await newSession(page, 'alpha')
        await page.getByTestId('project-header-alpha').click()
        await addSessionPanels(page, [id])
        const panel = page.getByTestId(`project-panel-session:${id}`)
        const c = await colours(page)
        await patchSession(page, id, { state: 'waiting_approval' })
        await expect(panel).toHaveAttribute('data-look', 'waiting')
        await expect(panel).toHaveCSS('border-top-width', '1px')
        await expect(panel).toHaveCSS('border-top-style', 'solid')
        await expect(panel).toHaveCSS('border-top-color', c.signal)
        await patchSession(page, id, { state: 'error' })
        await expect(panel).toHaveAttribute('data-look', 'stopped')
        await expect(panel).toHaveCSS('border-top-style', 'dashed')
      })
    })
  }

  test('a stop with a known cause loses its mark once it was read, and an error with none keeps it', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const unread = { lastSeq: 5, lastReadSeq: 0 }
    const read = { lastSeq: 5, lastReadSeq: 5 }
    const network = { state: 'error', interruption: { reason: 'network', at: 1 } }
    const limit = { state: 'limited', interruption: { reason: 'limit', at: 1 } }
    const rows: { title: string; look: Look; patch: Record<string, unknown> }[] = [
      { title: 'Unread net', look: 'stopped', patch: { ...network, ...unread } },
      { title: 'Read net', look: 'finished', patch: { ...network, ...read } },
      { title: 'Unread limit', look: 'stopped', patch: { ...limit, ...unread } },
      { title: 'Read limit', look: 'finished', patch: { ...limit, ...read } },
      { title: 'Read error', look: 'stopped', patch: { state: 'error', ...read } },
    ]
    const ids: string[] = []
    for (const _row of rows) ids.push(await newSession(page, 'alpha'))
    for (const [i, { title, patch }] of rows.entries()) await patchSession(page, ids[i]!, { name: title, ...patch })
    for (const [i, { title, look }] of rows.entries()) {
      const mark = page.getByTestId(`session-row-${ids[i]}`).locator('[data-testid^="tool-mark-"][data-state]')
      await expect(mark, title).toHaveAttribute('data-look', look)
    }
    await screenshots(page, 'session-marks')
  })

  test('the screenshots helper shoots the screen dark, then light, and leaves the theme as it was', async ({ page }, info) => {
    await setup(page, ['/tmp/alpha'])
    await newSession(page, 'alpha')
    await useScheme(page, 'dark')
    const folder = info.outputPath('shots')
    const shot: [string | null, string, unknown, unknown][] = []
    const watched = new Proxy(page, {
      get: (target, key) =>
        key === 'screenshot'
          ? async (o: PageScreenshotOptions & { path: string }) => (
              shot.push([await target.locator('html').getAttribute('data-theme-base'), basename(o.path), o.animations, o.caret]), target.screenshot(o)
            )
          : Reflect.get(target, key, target),
    })
    await screenshots(watched, 'sidebar', folder)
    expect(await page.locator('html').getAttribute('data-theme-base')).toBe('dark')
    expect(shot).toEqual([
      ['dark', 'sidebar-dark.png', 'disabled', 'hide'],
      ['light', 'sidebar-light.png', 'disabled', 'hide'],
    ])
    expect(readdirSync(folder).sort()).toEqual(['sidebar-dark.png', 'sidebar-light.png'])
    expect(readFileSync(join(folder, 'sidebar-light.png')).subarray(1, 4).toString()).toBe('PNG')
  })

  test('the spin settings and the orbit are gone', async ({ page }) => {
    await setup(page, ['/tmp/alpha'])
    const id = await newSession(page, 'alpha')
    await patchSession(page, id, { state: 'working' })
    await page.keyboard.press('Meta+k')
    await page.getByTestId('palette-input').fill('settings')
    await page.getByTestId('palette-item-action').click()
    await page.getByTestId('settings-tab-appearance').click()
    await expect(page.getByTestId('settings-send-with-mod-enter')).toBeVisible()
    await expect(page.getByTestId('settings-fold-composer')).toHaveCount(0)
    await expect(page.getByTestId('settings-spin-grid')).toHaveCount(0)
    await expect(page.getByTestId('settings-spin-icon')).toHaveCount(0)
    await page.keyboard.press('Escape')
    const root = await page.evaluate(() => ({ spinGrid: document.documentElement.dataset.spinGrid, spinIcon: document.documentElement.dataset.spinIcon }))
    expect(root).toEqual({ spinGrid: undefined, spinIcon: undefined })
    await expect(page.locator('.cc-orbit, .cc-orbit-ring, .cc-orbit-ring-layer')).toHaveCount(0)
    const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && /orbit/.test((a as CSSAnimation).animationName ?? '')).length)
    expect(running).toBe(0)
  })
}
