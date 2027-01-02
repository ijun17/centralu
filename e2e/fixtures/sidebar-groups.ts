import { expect, test, type Page } from '@playwright/test'
import { projectIdOf } from './control.js'
import { newSession, setup } from './project-screen.js'
import { setTextSize } from './pages.js'

export const PARENT = 'g-parent'
const KIDS = ['g-kid-1', 'g-kid-2']
const APP_SESSION = 'g-app-session'
const APP_KID = 'g-app-kid'

export async function seed(page: Page): Promise<{ plain: string; projectId: string; appKey: string }> {
  const plain = await newSession(page, 'alpha')
  const projectId = await projectIdOf(page, 'alpha')
  await page.evaluate(
    ([pid, ids]) => {
      const m = (window as any).__mock
      const base = [...m.heldSessions.values()][0]
      const emit = (id: string, name: string, extra: Record<string, unknown>) =>
        m.emit({
          type: 'session_created',
          sessionId: id,
          session: { ...base, id, name, worktree: null, parentSessionId: null, askedBy: null, appId: null, ...extra },
        })
      emit(ids.parent, 'parent', {})
      ids.kids.forEach((id: string, i: number) => emit(id, `kid ${i + 1}`, { parentSessionId: ids.parent, askedBy: ids.parent }))
      m.setExternalApps([
        {
          appId: 'slider',
          projectId: pid,
          dir: '/tmp/alpha/.centralu/apps/slider',
          name: 'Slider',
          version: '0.1.0',
          description: null,
          home: 'home',
          trusted: true,
          status: 'stopped',
          error: null,
          warnings: [],
        },
      ])
      emit(ids.appSession, 'mini app builder', { appId: 'slider' })
      emit(ids.appKid, 'mini app helper', { appId: 'slider', parentSessionId: ids.appSession, askedBy: ids.appSession })
    },
    [projectId, { parent: PARENT, kids: KIDS, appSession: APP_SESSION, appKid: APP_KID }] as const,
  )
  await expect(page.getByTestId(`session-row-${PARENT}`)).toBeVisible()
  const appKey = `${projectId}/slider`
  await expect(page.getByTestId(`app-fold-${appKey}`)).toBeVisible()
  return { plain, projectId, appKey }
}

const foldedGroups = (page: Page) => page.evaluate(() => (window as any).__store.getState().prefs.foldedGroups as string[])
const x = async (page: Page, testId: string) => (await page.getByTestId(testId).boundingBox())!.x
const markX = async (page: Page, rowId: string) =>
  (await page.getByTestId(rowId).getByTestId('tool-mark-claude').boundingBox())!.x

export function sidebarGroupTests(): void {
  test.describe('the sidebar indents sessions and folds their groups (#666)', () => {
    test.beforeEach(async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
    })

    test('sessions start under the project’s name, children and app sessions one level further', async ({ page }) => {
      const { plain, appKey } = await seed(page)

      const level1 = await markX(page, `session-row-${plain}`)
      expect(level1).toBeCloseTo(await x(page, 'project-header-alpha'), 0)
      expect(await markX(page, `session-row-${KIDS[0]}`)).toBeCloseTo(level1 + 20, 0)
      await expect(page.locator(`session-row[level="1"]`).filter({ has: page.getByTestId(`session-row-${plain}`) })).toHaveCount(1)
      await expect(page.locator(`session-row[level="2"]`).filter({ has: page.getByTestId(`session-row-${KIDS[0]}`) })).toHaveCount(1)

      await expect(page.locator('app-row').filter({ has: page.getByTestId(`app-row-${appKey}`) })).toHaveCount(1)
      await expect(page.locator('session-row[level="2"]').filter({ has: page.getByTestId(`app-session-row-${APP_SESSION}`) })).toHaveCount(1)
      await expect(page.locator('session-row[level="3"]').filter({ has: page.getByTestId(`app-session-row-${APP_KID}`) })).toHaveCount(1)

      const spill = await page.evaluate(() => {
        const bar = document.querySelector('[data-testid="sidebar"]')!
        return bar.scrollWidth - bar.clientWidth
      })
      expect(spill).toBeLessThanOrEqual(0)
    })

    test('an open row keeps its text where it was (owner, 2026-12-13, #2838)', async ({ page }) => {
      const { plain } = await seed(page)
      const before = await markX(page, `session-row-${plain}`)
      await page.getByTestId(`session-row-${plain}`).click()
      await expect(page.getByTestId(`session-row-${plain}`)).toHaveAttribute('aria-current', /.+/)
      expect(await markX(page, `session-row-${plain}`)).toBeCloseTo(before, 0)
      await page.getByTestId('project-header-alpha').click()
      await expect(page.getByTestId('project-header-alpha')).toHaveAttribute('aria-current', 'page')
    })

    for (const [label, width] of [['narrow', 0], ['wide', 420]] as const) {
      test(`every fold button stands clear of the content beside it, a row’s box runs from its mark to the row’s end and so does the drop line, ${label} sidebar`, async ({ page }) => {
        const { plain, appKey } = await seed(page)
        await page.evaluate((w) => (window as any).__store.getState().setSidebarWidth(w), width)
        await page.evaluate(
          ([ids]) => {
            const store = (window as any).__store
            const long = 'a session name far too long to fit in a narrow sidebar on one line'
            store.setState((s: any) => ({
              sessions: Object.fromEntries(
                Object.entries(s.sessions).map(([id, v]: [string, any]) => [id, ids.includes(id) ? { ...v, name: long } : v]),
              ),
            }))
          },
          [[PARENT, KIDS[0], APP_SESSION, APP_KID]] as const,
        )
        await expect(page.getByTestId(`session-row-${PARENT}`)).toContainText('a session name far too long')

        const left = async (locator: ReturnType<Page['locator']>) => (await locator.first().boundingBox())!.x
        const name = await left(page.getByTestId('project-header-alpha'))
        const project = (await page.getByTestId('project-fold-alpha').boundingBox())!
        expect(project.x + project.width).toBeLessThanOrEqual(name)
        expect(project.x + project.width / 2).toBeGreaterThan(name - 16)
        const header = (await page.getByTestId('project-alpha').locator('> project-row').boundingBox())!
        const dots = (await page.getByTestId('project-menu-alpha').boundingBox())!
        for (const [fold, row] of [[`children-fold-${PARENT}`, `session-row-${PARENT}`], [`app-fold-${appKey}`, `app-row-${appKey}`], [`children-fold-${APP_SESSION}`, `app-session-row-${APP_SESSION}`]] as const) {
          const content = (await page.getByTestId(row).boundingBox())!
          const box = (await page.getByTestId(row).locator('xpath=ancestor::*[self::session-row or self::app-row][1]').boundingBox())!
          const arrow = (await page.getByTestId(fold).boundingBox())!
          const mark = await left(page.getByTestId(row).locator('> *'))
          expect(box.x, row).toBeCloseTo(mark - 6, 0)
          expect(box.x + box.width, row).toBeCloseTo(header.x + header.width, 0)
          expect(arrow.x + 1, fold).toBeGreaterThanOrEqual(content.x + content.width - 0.5)
          expect(arrow.x + arrow.width / 2, fold).toBeCloseTo(dots.x - 11, 0)
        }

        const spill = await page.evaluate(() => {
          const bar = document.querySelector('[data-testid="sidebar"]')!
          return bar.scrollWidth - bar.clientWidth
        })
        expect(spill).toBeLessThanOrEqual(0)

        for (const [id, parent] of [[plain, ''], [KIDS[0], PARENT]] as const) {
          const li = page.getByTestId(`session-row-${id}`).locator('xpath=ancestor::*[self::session-row or self::app-row][1]')
          await li.evaluate((el, under) => {
            const dt = new DataTransfer()
            dt.setData('application/x-cc-session', 'someone-else')
            dt.setData(`application/x-cc-under.${under}`, 'someone-else')
            const r = el.getBoundingClientRect()
            el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 5, clientY: r.top + 2 }))
          }, parent)
          await expect
            .poll(() => li.evaluate((el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el, '::after').width)))
            .toBeCloseTo(await markX(page, `session-row-${id}`), 0)
          await li.evaluate((el) => el.dispatchEvent(new DragEvent('dragleave', { bubbles: true })))
        }
      })
    }

    for (const [label, width] of [['narrow', 0], ['wide', 420]] as const) {
      test(`a row's chevron is a large target that takes a press at every point, ${label} sidebar`, async ({ page }) => {
        const { plain, appKey } = await seed(page)
        await page.evaluate((w) => (window as any).__store.getState().setSidebarWidth(w), width)
        await page.evaluate(
          ([plainId, parentId, kidId]) => {
            const long = 'a session name far too long to fit in a narrow sidebar on one line'
            ;(window as any).__store.setState((s: any) => ({
              sessions: Object.fromEntries(
                Object.entries(s.sessions).map(([id, v]: [string, any]) => [
                  id,
                  id === plainId
                    ? { ...v, backgroundTasks: [{ id: 't', status: 'running', description: 'build', ambient: false }] }
                    : id === kidId
                      ? { ...v, merged: true }
                      : id === parentId
                        ? { ...v, name: long, pr: { number: 12, state: 'open', url: 'https://example.test/pull/12' } }
                        : v,
                ]),
              ),
            }))
          },
          [plain, PARENT, KIDS[0]] as const,
        )
        await page.getByTestId(`children-fold-${PARENT}`).click()
        await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toHaveCount(0)
        await page.getByTestId(`children-fold-${PARENT}`).click()
        await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toBeVisible()
        await expect(page.getByTestId(`background-mark-${plain}`)).toBeVisible()

        await page.mouse.move(700, 600)
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await expect(page.getByTestId(`children-fold-${PARENT}-tip`)).toHaveCount(0)
        await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {}))))
        for (const id of ['project-fold-alpha', `children-fold-${PARENT}`, `app-fold-${appKey}`, `children-fold-${APP_SESSION}`]) {
          const button = page.getByTestId(id)
          await button.scrollIntoViewIfNeeded()
          const box = (await button.boundingBox())!
          expect(box.width, id).toBeGreaterThanOrEqual(24)
          expect(box.height, id).toBeGreaterThanOrEqual(24)
          const inset = 3
          const probes: [number, number][] = [
            [inset, inset],
            [box.width - inset, inset],
            [inset, box.height - inset],
            [box.width - inset, box.height - inset],
            [box.width / 2, inset],
            [box.width / 2, box.height - inset],
            [inset, box.height / 2],
            [box.width - inset, box.height / 2],
          ]
          for (const [dx, dy] of probes) {
            const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('button')?.getAttribute('data-testid'), [box.x + dx, box.y + dy])
            expect(hit, `${id} at ${dx},${dy}`).toBe(id)
          }
        }

        const fit = await page.evaluate(() => {
          const bar = document.querySelector('[data-testid="sidebar"]')!
          return bar.scrollWidth - bar.clientWidth
        })
        expect(fit).toBeLessThanOrEqual(0)
      })
    }

    test('the marks at the right stand in two columns: the plus over the dots, a project’s last count over the fold arrows', async ({ page }) => {
      const { projectId } = await seed(page)
      await page.evaluate((id) => (window as any).__mock.emit({ type: 'state_change', sessionId: id, state: 'working' }), PARENT)
      const middle = async (testId: string) => {
        const box = (await page.getByTestId(testId).boundingBox())!
        return box.x + box.width / 2
      }
      const dots = await middle('project-menu-alpha')
      expect(await middle('add-project')).toBeCloseTo(dots, 0)
      expect(await middle(`session-menu-${PARENT}`)).toBeCloseTo(dots, 0)
      const arrow = await middle(`children-fold-${PARENT}`)
      await expect(page.getByTestId('fold-summary-alpha')).toHaveText('1')
      expect(await middle('fold-summary-alpha')).toBeCloseTo(arrow, 0)
      await page.evaluate((id) => {
        const store = (window as any).__store
        const { projects } = store.getState()
        store.setState({ projects: { ...projects, [id]: { ...projects[id], placeOf: { hubId: 'hub', projectId: 'elsewhere', hubName: 'Attic' } } } })
      }, projectId)
      await expect(page.getByTestId('project-machine-alpha')).toHaveText('Attic')
      expect(await middle('fold-summary-alpha')).toBeCloseTo(arrow, 0)
    })

    test('a row opens at every point its box covers, beside the dots and in the empty place of an app’s Stop too', async ({ page }) => {
      const { plain, appKey } = await seed(page)
      await page.setViewportSize({ width: 1280, height: 1200 })
      for (const [id, fromRight] of [[`session-row-${KIDS[0]}`, 3], [`app-row-${appKey}`, 3], [`session-row-${plain}`, 3], [`app-row-${appKey}`, 17]] as const) {
        const li = page.getByTestId(id).locator('xpath=ancestor::*[self::session-row or self::app-row][1]')
        const { width, height } = (await li.boundingBox())!
        await li.click({ position: { x: width - fromRight, y: height / 2 } })
        await expect(page.getByTestId(id), `${id}, ${fromRight} px from its end`).toHaveAttribute('aria-current', 'page')
      }
    })

    test('a right click on a row opens its menu where the pointer is, and leaves the text field its own (#3197)', async ({ page }) => {
      const { plain } = await seed(page)
      await page.setViewportSize({ width: 1280, height: 1200 })
      for (const [row, menu] of [[`session-row-${plain}`, `session-menu-open-${plain}`], [`app-session-row-${APP_SESSION}`, `session-menu-open-${APP_SESSION}`], ['project-header-alpha', 'project-menu-open-alpha']] as const) {
        const box = (await page.getByTestId(row).boundingBox())!
        await page.mouse.click(box.x + 20, box.y + 10, { button: 'right' })
        const opened = page.getByTestId(menu)
        await expect(opened).toBeVisible()
        await expect.poll(async () => Math.round((await opened.boundingBox())!.x - box.x - 20)).toBe(0)
        await page.keyboard.press('Escape')
        await expect(opened).toBeHidden()
      }
      await expect(page.getByTestId(`session-row-${plain}`)).toBeVisible()
      await page.getByTestId(`session-row-${plain}`).dblclick()
      const native = await page.getByTestId(`session-name-input-${plain}`).evaluate((el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
      expect(native).toBe(true)
      await expect(page.getByTestId(`session-menu-open-${plain}`)).toHaveCount(0)
    })

    test('a press on the fold arrow folds and opens nothing', async ({ page }) => {
      const { plain } = await seed(page)
      await page.getByTestId(`session-row-${plain}`).click()
      await page.getByTestId(`children-fold-${PARENT}`).dblclick()
      await page.getByTestId(`children-fold-${PARENT}`).click()
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toHaveCount(0)
      await expect(page.getByTestId(`session-row-${plain}`)).toHaveAttribute('aria-current', 'page')
      await expect(page.getByTestId(`session-name-input-${PARENT}`)).toHaveCount(0)
    })

    for (const [label, width, textSize] of [['usual', 240, 1], ['narrowest', 0, 1], ['narrowest at 125 % text', 0, 1.25]] as const) {
      test(`marks, badges, arrow and dots never lie on each other down to the fifth level, ${label} sidebar`, async ({ page }) => {
        await seed(page)
        await page.evaluate((parent) => {
          const w = window as any
          w.__store.setState((s: any) => ({ machines: { ...s.machines, m1: { id: 'm1', name: 'Studio computer', status: 'connected', reach: { reachable: true }, sshTarget: 'studio' } } }))
          const base = w.__store.getState().sessions[parent]
          let above = parent
          for (let level = 2; level <= 6; level++) {
            const id = `deep-${level}`
            w.__mock.emit({
              type: 'session_created',
              sessionId: id,
              session: { ...base, id, name: 'a session name far too long to fit', machine: level === 4 ? 'm1' : null, starred: true, pr: { number: 1234, state: 'open', url: 'https://example.test/pull/1234' }, parentSessionId: above, askedBy: above },
            })
            above = id
          }
        }, PARENT)
        await setTextSize(page, textSize)
        await page.evaluate((w) => (window as any).__store.getState().setSidebarWidth(w), width)
        await expect.poll(async () => Math.round((await page.getByTestId('sidebar').boundingBox())!.width)).toBe(width || 180)
        await expect(page.locator('session-row[level="5"]').first()).toBeVisible()

        const faults = await page.getByTestId('project-alpha').evaluate((project) => {
          const out: string[] = []
          for (const li of project.querySelectorAll('session-row[level]')) {
            li.scrollIntoView({ block: 'nearest' })
            const id = li.querySelector('[data-testid*="-row-"]')!.getAttribute('data-testid')
            const mark = li.querySelector('[data-testid^="tool-mark-"]')?.getBoundingClientRect()
            const parts = [...li.children].map((el) => el.getBoundingClientRect())
            parts.forEach((part, i) => {
              const next = parts[i + 1]
              if (next && part.right > next.left + 0.5) out.push(`${id}: part ${i} ends at ${part.right}, the next begins at ${next.left}`)
            })
            if (parts.at(-1)!.right > li.getBoundingClientRect().right + 0.5) out.push(`${id}: runs out of its box`)
            if (mark && !(document.elementFromPoint(mark.right - 1, mark.top + mark.height / 2)?.closest('[data-testid^="tool-mark-"]') && mark.right <= parts[0]!.right)) out.push(`${id}: its mark is cut or covered`)
            for (const held of li.querySelectorAll('button[data-testid^="session-row-"] > *, [data-testid^="session-machine-"]')) {
              const r = held.getBoundingClientRect()
              const seen = document.elementsFromPoint(r.right - 1, r.top + r.height / 2).includes(held)
              if (seen && r.right > parts[0]!.right + 0.5) out.push(`${id}: ${held.getAttribute('data-testid')} shows past its part`)
            }
          }
          return out
        })
        expect(faults).toEqual([])
      })
    }

    test('folding a session’s children hides them, with no count or dot on its row (owner, 2026-12-13, #2838); unfolding shows them', async ({ page }) => {
      await seed(page)

      await page.getByTestId(`children-fold-${PARENT}`).click()
      for (const id of KIDS) await expect(page.getByTestId(`session-row-${id}`)).toHaveCount(0)
      await expect(page.locator('[data-testid^="children-folded-"]')).toHaveCount(0)
      await expect(page.getByTestId(`children-fold-${PARENT}`)).toHaveAttribute('aria-expanded', 'false')
      await expect(page.getByTestId(`app-session-row-${APP_KID}`)).toBeVisible()
      await expect.poll(() => foldedGroups(page)).toEqual([`session:${PARENT}`])

      await page.getByTestId(`children-fold-${PARENT}`).click()
      for (const id of KIDS) await expect(page.getByTestId(`session-row-${id}`)).toBeVisible()
      expect(await foldedGroups(page)).toEqual([])
    })

    test('a fold survives a reload', async ({ page }) => {
      const { appKey: key } = await seed(page)
      await page.getByTestId(`app-fold-${key}`).click()
      await expect(page.getByTestId(`app-session-row-${APP_SESSION}`)).toHaveCount(0)
      await expect.poll(() => foldedGroups(page)).toEqual([`app:${key}`])

      await page.reload()
      await expect(page.getByTestId('add-project')).toBeVisible()
      await page.evaluate(() => (window as any).__store.getState().addProject('/tmp/alpha'))
      expect((await seed(page)).appKey).toBe(key)
      await expect(page.getByTestId(`app-session-row-${APP_SESSION}`)).toHaveCount(0)
      expect(await foldedGroups(page)).toEqual([`app:${key}`])

      await page.getByTestId(`app-fold-${key}`).click()
      await expect(page.getByTestId(`app-session-row-${APP_SESSION}`)).toBeVisible()
      expect(await foldedGroups(page)).toEqual([])
    })

    test('a deleted session’s fold is dropped, not kept toward the cap', async ({ page }) => {
      await seed(page)
      await page.getByTestId(`children-fold-${PARENT}`).click()
      await expect.poll(() => foldedGroups(page)).toEqual([`session:${PARENT}`])
      await page.evaluate((id) => (window as any).__mock.emit({ type: 'session_deleted', sessionId: id }), PARENT)
      await expect(page.getByTestId(`session-row-${PARENT}`)).toHaveCount(0)
      await expect.poll(() => foldedGroups(page)).toEqual([])
    })

    test('Left and Right type into the rename field and an input method, they do not fold', async ({ page }) => {
      await seed(page)

      await page.getByTestId(`session-row-${PARENT}`).dblclick()
      const input = page.getByTestId(`session-name-input-${PARENT}`)
      await expect(input).toBeFocused()
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('ArrowRight')
      await expect(input).toBeVisible()
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(input).toHaveCount(0)

      const row = page.getByTestId(`session-row-${PARENT}`)
      await row.focus()
      for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
        await row.evaluate((el, i) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true, ...i })), init)
      }
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toBeVisible()
      expect(await foldedGroups(page)).toEqual([])
      await page.keyboard.press('ArrowLeft')
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toHaveCount(0)
    })

    test('an app’s sessions fold under the app row, with no count on it', async ({ page }) => {
      const { appKey } = await seed(page)
      await page.getByTestId(`app-fold-${appKey}`).click()
      await expect(page.getByTestId(`app-session-row-${APP_SESSION}`)).toHaveCount(0)
      await expect(page.getByTestId(`app-session-row-${APP_KID}`)).toHaveCount(0)
      await expect(page.locator('[data-testid^="app-folded-"]')).toHaveCount(0)
      await expect(page.getByTestId(`app-row-${appKey}`)).toBeVisible()
      await expect.poll(() => foldedGroups(page)).toEqual([`app:${appKey}`])

      await page.getByTestId(`app-fold-${appKey}`).click()
      await expect(page.getByTestId(`app-session-row-${APP_SESSION}`)).toBeVisible()
    })

    test('Left folds and Right unfolds the focused row’s group', async ({ page }) => {
      const { plain, appKey } = await seed(page)

      await page.getByTestId(`session-row-${PARENT}`).focus()
      await page.keyboard.press('ArrowLeft')
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toHaveCount(0)
      await page.keyboard.press('ArrowRight')
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toBeVisible()

      await page.getByTestId(`session-row-${plain}`).focus()
      await page.keyboard.press('ArrowLeft')
      expect(await foldedGroups(page)).toEqual([])
      await page.getByTestId(`session-row-${PARENT}`).focus()
      await page.keyboard.press('Shift+ArrowLeft')
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toBeVisible()

      await page.getByTestId(`app-row-${appKey}`).focus()
      await page.keyboard.press('ArrowLeft')
      await expect(page.getByTestId(`app-session-row-${APP_SESSION}`)).toHaveCount(0)
      await page.keyboard.press('ArrowRight')
      await expect(page.getByTestId(`app-session-row-${APP_SESSION}`)).toBeVisible()
    })

    test('selecting a hidden session unfolds the groups that hide it', async ({ page }) => {
      const { appKey } = await seed(page)
      await page.getByTestId(`children-fold-${PARENT}`).click()
      await page.getByTestId(`app-fold-${appKey}`).click()
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toHaveCount(0)
      await expect(page.getByTestId(`app-session-row-${APP_KID}`)).toHaveCount(0)

      await page.evaluate((id) => (window as any).__store.getState().focusSession(id), KIDS[0])
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toBeVisible()
      await expect(page.getByTestId(`session-row-${KIDS[0]}`)).toHaveAttribute('aria-current', 'page')
      await expect(page.getByTestId(`app-session-row-${APP_KID}`)).toHaveCount(0)
      await expect.poll(() => foldedGroups(page)).toEqual([`app:${appKey}`])

      await page.evaluate((id) => (window as any).__store.getState().focusSession(id), APP_KID)
      await expect(page.getByTestId(`app-session-row-${APP_KID}`)).toBeVisible()
      await expect(page.getByTestId(`app-session-row-${APP_KID}`)).toHaveAttribute('aria-current', 'page')
      expect(await foldedGroups(page)).toEqual([])
    })

    test('selecting a hidden session from the search opens its group', async ({ page }) => {
      await seed(page)
      await page.getByTestId(`children-fold-${PARENT}`).click()
      await expect(page.getByTestId(`session-row-${KIDS[1]}`)).toHaveCount(0)

      await page.getByTestId('search-button').click()
      const field = page.getByTestId('palette-input')
      await expect(field).toBeFocused()
      await page.keyboard.type('kid 2')
      await expect(field).toHaveValue('kid 2')
      await expect(page.locator('[data-testid^="palette-item-"]').first()).toContainText('kid 2')
      await page.keyboard.press('Enter')
      await expect(page.getByTestId(`session-row-${KIDS[1]}`)).toHaveAttribute('aria-current', 'page')
    })

    test("a session another started moves among its siblings, never out from under its parent, and goes onto the grid", async ({ page }) => {
      const { plain } = await seed(page)
      const order = () =>
        page.getByTestId('project-alpha').locator('[data-testid^="session-row-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('session-row-', '')))
      await expect.poll(order).toEqual([plain, PARENT, ...KIDS])
      await page.dragAndDrop(`[data-testid="session-row-${KIDS[1]}"]`, `[data-testid="session-row-${KIDS[0]}"]`, { targetPosition: { x: 10, y: 2 } })
      await expect.poll(order).toEqual([plain, PARENT, KIDS[1], KIDS[0]])

      await page.dragAndDrop(`[data-testid="session-row-${KIDS[0]}"]`, `[data-testid="session-row-${plain}"]`, { targetPosition: { x: 10, y: 2 } })
      await expect.poll(order).toEqual([plain, PARENT, KIDS[1], KIDS[0]])
      await expect(page.getByTestId(`session-row-${KIDS[0]}`).locator('xpath=ancestor::*[self::session-row or self::app-row][1]')).toHaveAttribute('level', '2')

      await page.evaluate((kid: string) => {
        const m = (window as any).__mock
        m.heldSessions.set(kid, { ...[...m.heldSessions.values()][0], ...(window as any).__store.getState().sessions[kid] })
      }, KIDS[0]!)
      await page.dragAndDrop(`[data-testid="session-row-${KIDS[0]}"]`, '[data-testid="grid-button"]')
      await expect(page.getByTestId(`grid-panel-${KIDS[0]}`)).toBeVisible()
    })

    test('dragging a session or a project still reorders with the indentation and a fold in place', async ({ page }) => {
      const { plain } = await seed(page)
      await page.getByTestId(`children-fold-${PARENT}`).click()
      await page.dragAndDrop(`[data-testid="session-row-${PARENT}"]`, `[data-testid="session-row-${plain}"]`, {
        targetPosition: { x: 10, y: 2 },
      })
      await expect
        .poll(async () => (await page.getByTestId('project-alpha').locator('session-row[level="1"] [data-testid^="session-row-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))))
        .toEqual([`session-row-${PARENT}`, `session-row-${plain}`])

      await page.getByTestId(`children-fold-${PARENT}`).click()
      await expect(page.getByTestId(`children-of-${PARENT}`)).toHaveAttribute('data-fold', 'open')
      await expect(page.getByTestId(`session-row-${KIDS[0]}`).locator('xpath=ancestor::*[self::session-row or self::app-row][1]')).toHaveAttribute('draggable', 'true')

      await page.evaluate((p: string) => ((window as any).__mock.nextPickedDirectory = p), '/tmp/beta')
      await page.getByTestId('add-project').click()
      await expect(page.getByTestId('project-beta')).toBeVisible()
      const projects = () => page.evaluate(() => Object.values((window as any).__store.getState().projects).map((p: any) => p.name as string))
      expect(await projects()).toEqual(['alpha', 'beta'])
      await page.dragAndDrop('[data-testid="project-header-beta"]', '[data-testid="project-alpha"]', { targetPosition: { x: 10, y: 2 } })
      await expect.poll(projects).toEqual(['beta', 'alpha'])
    })
  })
}
