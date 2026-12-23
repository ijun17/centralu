import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

const PARENT = 'g-parent'
const KIDS = ['g-kid-1', 'g-kid-2']
const APP_SESSION = 'g-app-session'
const APP_KID = 'g-app-kid'

async function seed(page: Page): Promise<{ plain: string; projectId: string; appKey: string }> {
  const plain = await newSession(page, 'alpha')
  const projectId = await page.evaluate(
    () => (Object.values((window as any).__store.getState().projects) as { id: string; name: string }[]).find((p) => p.name === 'alpha')!.id,
  )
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
      const manifest = (appId: string, projectId: string | null) => ({
        appId,
        projectId,
        dir: `/tmp/${appId}`,
        name: appId,
        version: '0.1.0',
        description: null,
        home: 'home',
        trusted: true,
        status: 'stopped',
        error: null,
        warnings: [],
      })
      m.setExternalApps([
        manifest('tool', null),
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
      emit(ids.appSession, 'add-on builder', { appId: 'slider' })
      emit('g-user-app-session', 'user add-on builder', { projectId: null, appId: 'tool' })
      emit(ids.appKid, 'add-on helper', { appId: 'slider', parentSessionId: ids.appSession, askedBy: ids.appSession })
    },
    [projectId, { parent: PARENT, kids: KIDS, appSession: APP_SESSION, appKid: APP_KID }] as const,
  )
  await expect(page.getByTestId(`session-row-${PARENT}`)).toBeVisible()
  await expect(page.getByTestId(`app-session-row-${APP_SESSION}`)).toBeVisible()
  return { plain, projectId, appKey: `${projectId}/slider` }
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

    test('sessions stand one level under the project, children and app sessions one level further', async ({ page }) => {
      const { plain, appKey } = await seed(page)

      const sectionX = (await page.getByTestId('project-alpha').boundingBox())!.x
      const level1 = (await page.getByTestId(`session-row-${plain}`).locator('xpath=ancestor::li[1]').boundingBox())!.x - sectionX
      const level2 = (await page.getByTestId(`session-row-${KIDS[0]}`).locator('xpath=ancestor::li[1]').boundingBox())!.x - sectionX
      expect(level2 - level1).toBeCloseTo(16, 0)
      await expect(page.locator(`li[data-level="1"]`).filter({ has: page.getByTestId(`session-row-${plain}`) })).toHaveCount(1)
      await expect(page.locator(`li[data-level="2"]`).filter({ has: page.getByTestId(`session-row-${KIDS[0]}`) })).toHaveCount(1)

      await expect(page.locator('li[data-level="1"]').filter({ has: page.getByTestId(`app-row-${appKey}`) })).toHaveCount(1)
      await expect(page.locator('li[data-level="2"]').filter({ has: page.getByTestId(`app-session-row-${APP_SESSION}`) })).toHaveCount(1)
      await expect(page.locator('li[data-level="3"]').filter({ has: page.getByTestId(`app-session-row-${APP_KID}`) })).toHaveCount(1)

      expect(await markX(page, `session-row-${plain}`)).toBeCloseTo(await markX(page, `session-row-${PARENT}`), 0)
      expect(await x(page, `children-fold-${PARENT}`)).toBeLessThan(await markX(page, `session-row-${PARENT}`))

      const spill = await page.evaluate(() => {
        const bar = document.querySelector('[data-testid="sidebar"]')!
        return bar.scrollWidth - bar.clientWidth
      })
      expect(spill).toBeLessThanOrEqual(0)
    })

    test('an open row and its project line show no bar, and the row keeps its text where it was (owner, 2026-12-13, #2838)', async ({ page }) => {
      const { plain } = await seed(page)
      const before = await markX(page, `session-row-${plain}`)
      await page.getByTestId(`session-row-${plain}`).click()
      await expect(page.getByTestId(`session-row-${plain}`)).toHaveAttribute('aria-current', /.+/)
      await expect(page.getByTestId(`session-row-${plain}`)).toHaveCSS('border-left-width', '0px')
      expect(await markX(page, `session-row-${plain}`)).toBeCloseTo(before, 0)
      await page.getByTestId('project-header-alpha').click()
      await expect(page.getByTestId('project-header-alpha')).toHaveAttribute('aria-current', 'page')
      await expect(page.getByTestId('project-header-alpha').locator('xpath=ancestor::header[1]')).toHaveCSS('border-left-width', '0px')
    })

    for (const [label, width] of [['narrow', 0], ['wide', 420]] as const) {
      test(`each level's content starts one step right of its parent's content, ${label} sidebar`, async ({ page }) => {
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
        const plainMark = await markX(page, `session-row-${plain}`)
        const parentMark = await markX(page, `session-row-${PARENT}`)
        const kidMark = await markX(page, `session-row-${KIDS[0]}`)
        const appIcon = await left(page.getByTestId(`app-row-${appKey}`).locator('> span').first())
        const appSessionMark = await markX(page, `app-session-row-${APP_SESSION}`)
        const appKidMark = await markX(page, `app-session-row-${APP_KID}`)
        const userAppIcon = await left(page.getByTestId('app-row-_user/tool').locator('> span').first())
        const userAppTitle = await left(page.getByText('Other add-ons', { exact: true }))

        expect(plainMark - name).toBeCloseTo(16, 0)
        expect(kidMark - parentMark).toBeCloseTo(16, 0)
        expect(parentMark).toBeCloseTo(plainMark, 0)
        expect(appIcon).toBeCloseTo(plainMark, 0)
        expect(appSessionMark).toBeCloseTo(kidMark, 0)
        expect(appKidMark - appSessionMark).toBeCloseTo(16, 0)
        expect(userAppIcon - userAppTitle).toBeCloseTo(16, 0)

        const gutter = async (testId: string, contentX: number) => {
          const box = (await page.getByTestId(testId).boundingBox())!
          return { right: box.x + box.width, contentX }
        }
        const project = (await page.getByTestId('project-fold-alpha').boundingBox())!
        expect(project.x + project.width / 2).toBeLessThan(name)
        expect(project.x + project.width / 2).toBeGreaterThan(name - 16)
        for (const [id, mark] of [[`children-fold-${PARENT}`, parentMark], [`app-fold-${appKey}`, appIcon], [`children-fold-${APP_SESSION}`, appSessionMark]] as const) {
          const { right, contentX } = await gutter(id, mark)
          expect(right).toBeLessThanOrEqual(contentX)
          expect(contentX - right).toBeLessThan(16)
        }

        const fit = await page.evaluate((id) => {
          const bar = document.querySelector('[data-testid="sidebar"]')!
          const row = document.querySelector(`[data-testid="app-session-row-${id}"]`)!
          return { spill: bar.scrollWidth - bar.clientWidth, height: row.getBoundingClientRect().height }
        }, APP_KID)
        expect(fit.spill).toBeLessThanOrEqual(0)
        const plainHeight = (await page.getByTestId(`session-row-${plain}`).boundingBox())!.height
        expect(fit.height).toBeCloseTo(plainHeight, 0)

        for (const [id, parent] of [[plain, ''], [KIDS[0], PARENT]] as const) {
          const li = page.getByTestId(`session-row-${id}`).locator('xpath=ancestor::li[1]')
          await li.evaluate((el, under) => {
            const dt = new DataTransfer()
            dt.setData('application/x-cc-session', 'someone-else')
            dt.setData(`application/x-cc-under.${under}`, 'someone-else')
            const r = el.getBoundingClientRect()
            el.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 5, clientY: r.top + 2 }))
          }, parent)
          await expect
            .poll(() => li.evaluate((el) => parseFloat(getComputedStyle(el, '::after').width) - el.getBoundingClientRect().width))
            .toBeCloseTo(0, 0)
          await li.evaluate((el) => el.dispatchEvent(new DragEvent('dragleave', { bubbles: true })))
        }
      })
    }

    for (const [label, width] of [['narrow', 0], ['wide', 420]] as const) {
      test(`a row's chevron is a large target clear of its title, and every part of a row is centred on its line, ${label} sidebar`, async ({ page }) => {
        const { plain, appKey } = await seed(page)
        await page.evaluate(() => ((window as any).__mock.nextPickedDirectory = '/tmp/beta'))
        await page.getByTestId('add-project').click()
        await expect(page.getByTestId('project-beta')).toBeVisible()
        const betaSession = await newSession(page, 'beta')
        await page.evaluate((id) => (window as any).__store.setState((s: any) => ({ sessions: { ...s.sessions, [id]: { ...s.sessions[id], state: 'working' } } })), betaSession)
        await page.getByTestId('project-fold-beta').click()
        await expect(page.getByTestId('fold-summary-beta')).toBeVisible()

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

        const centres = (rowId: string, partIds: string[]) =>
          page.evaluate(
            ([row, parts]) => {
              const mid = (el: Element) => {
                const r = el.getBoundingClientRect()
                return r.top + r.height / 2
              }
              const find = (id: string) => {
                const el = document.querySelector(`[data-testid="${id}"]`)
                if (!el) throw new Error(`no ${id}`)
                return el
              }
              const rowEl = find(row)
              const line = rowEl.closest('header') ?? rowEl
              const out: Record<string, number> = { '(row)': mid(line) }
              for (const part of parts) {
                const el = part === 'title' ? rowEl.querySelector('.truncate')! : part === 'mark' ? rowEl.firstElementChild! : find(part)
                out[part] = mid(el)
              }
              return out
            },
            [rowId, partIds] as const,
          )
        const expectCentred = async (rowId: string, partIds: string[]) => {
          const c = await centres(rowId, partIds)
          for (const [part, y] of Object.entries(c)) {
            if (part !== '(row)') expect(Math.abs(y - c['(row)']!), `${part} on ${rowId}: ${JSON.stringify(c)}`).toBeLessThanOrEqual(1)
          }
        }

        await expectCentred('project-header-alpha', ['project-fold-alpha', 'project-menu-alpha'])
        await expectCentred('project-header-beta', ['project-fold-beta', 'fold-summary-beta', 'project-menu-beta'])
        await expectCentred(`session-row-${plain}`, ['mark', 'title', `session-menu-${plain}`])
        await expectCentred(`session-row-${PARENT}`, ['mark', 'title', `pr-badge-${PARENT}`, `children-fold-${PARENT}`, `session-menu-${PARENT}`])
        await expectCentred(`session-row-${KIDS[0]}`, ['mark', 'title', `merged-badge-${KIDS[0]}`, `session-menu-${KIDS[0]}`])
        await expectCentred(`app-row-${appKey}`, ['mark', 'title', `app-fold-${appKey}`])
        await expectCentred(`app-session-row-${APP_SESSION}`, ['mark', 'title', `children-fold-${APP_SESSION}`, `session-menu-${APP_SESSION}`])
        await expectCentred(`app-session-row-${APP_KID}`, ['mark', 'title', `session-menu-${APP_KID}`])
        await expectCentred('app-row-_user/tool', ['mark', 'title', 'app-fold-_user/tool'])
        await expectCentred('app-session-row-g-user-app-session', ['mark', 'title'])
        const header = await page.evaluate(() => {
          const mid = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2
          const section = document.querySelector('[data-testid="user-apps"] > header')!
          return [...section.children].map((el) => mid(el.querySelector('button') ?? el) - mid(section))
        })
        for (const d of header) expect(Math.abs(d)).toBeLessThanOrEqual(1)

        await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {}))))
        for (const id of ['project-fold-alpha', `children-fold-${PARENT}`, `app-fold-${appKey}`, `children-fold-${APP_SESSION}`]) {
          const button = page.getByTestId(id)
          const box = (await button.boundingBox())!
          expect(box.width, id).toBeGreaterThanOrEqual(24)
          expect(box.height, id).toBeGreaterThanOrEqual(24)
          const glyph = (await button.locator('svg').boundingBox())!
          expect(glyph.width, `${id} glyph`).toBeGreaterThanOrEqual(14)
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
          const isProject = id === 'project-fold-alpha'
          const nextX = isProject
            ? (await page.getByTestId('project-header-alpha').boundingBox())!.x
            : await page.evaluate((fold) => {
                const li = document.querySelector(`[data-testid="${fold}"]`)!.closest('li')!
                return li.querySelector('[data-testid^="tool-mark"], [data-testid^="app-row-"] > span')!.getBoundingClientRect().left
              }, id)
          expect(nextX - (glyph.x + glyph.width), `${id} gap to the ${isProject ? "project's name" : "row's mark"}`).toBeGreaterThanOrEqual(6)
        }

        const plainMark = await markX(page, `session-row-${plain}`)
        expect(await markX(page, `session-row-${KIDS[0]}`)).toBeCloseTo(plainMark + 16, 0)
        await page.mouse.move(700, 600)
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        await expect(page.getByTestId(`children-fold-${PARENT}-tip`)).toHaveCount(0)
        const fit = await page.evaluate(() => {
          const bar = document.querySelector('[data-testid="sidebar"]')!
          return bar.scrollWidth - bar.clientWidth
        })
        expect(fit).toBeLessThanOrEqual(0)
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
      await seed(page)
      const key = '_user/tool'
      await page.getByTestId(`app-fold-${key}`).click()
      await expect(page.getByTestId('app-session-row-g-user-app-session')).toHaveCount(0)
      await expect.poll(() => foldedGroups(page)).toEqual([`app:${key}`])

      await page.reload()
      await expect(page.getByTestId('add-project')).toBeVisible()
      await page.evaluate((p: string) => ((window as any).__mock.nextPickedDirectory = p), '/tmp/alpha')
      await page.getByTestId('add-project').click()
      await seed(page)
      await expect(page.getByTestId('app-session-row-g-user-app-session')).toHaveCount(0)
      expect(await foldedGroups(page)).toEqual([`app:${key}`])

      await page.getByTestId(`app-fold-${key}`).click()
      await expect(page.getByTestId('app-session-row-g-user-app-session')).toBeVisible()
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
      await expect(page.getByTestId(`session-row-${KIDS[0]}`).locator('xpath=ancestor::li[1]')).toHaveAttribute('data-level', '2')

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
        .poll(async () => (await page.getByTestId('project-alpha').locator('li[data-level="1"] [data-testid^="session-row-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))))
        .toEqual([`session-row-${PARENT}`, `session-row-${plain}`])

      await page.getByTestId(`children-fold-${PARENT}`).click()
      await expect(page.getByTestId(`children-of-${PARENT}`)).toHaveAttribute('data-fold', 'open')
      await expect(page.getByTestId(`session-row-${KIDS[0]}`).locator('xpath=ancestor::li[1]')).toHaveAttribute('draggable', 'true')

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
