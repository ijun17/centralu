import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'

const tinted = (page: Page) => page.getByTestId('sidebar').locator('section[data-selected]')
const marked = (page: Page) => page.getByTestId('sidebar').locator('[aria-current]')

const layout = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector('[data-testid="sidebar"]')!
    const boxes = [
      ...bar.querySelectorAll(
        'section, section > header, [data-testid^="project-fold-"], [data-testid^="project-header-"], [data-testid^="session-row-"]',
      ),
    ].map((el) => {
      const r = el.getBoundingClientRect()
      return `${el.getAttribute('data-testid') ?? el.tagName} ${r.x.toFixed(1)},${r.y.toFixed(1)} ${r.width.toFixed(1)}x${r.height.toFixed(1)}`
    })
    return { boxes, overflow: bar.scrollWidth - bar.clientWidth }
  })

export function sidebarSelectionTests(): void {
  test.describe('the sidebar shows which project is open', () => {
    test('opening a project screen tints that project’s group and marks its name row', async ({ page }) => {
      await setup(page, ['/tmp/alpha', '/tmp/beta'])
      const a = await newSession(page, 'alpha')

      await page.getByTestId('project-header-alpha').click()
      await expect(page.getByTestId('project-view-name')).toHaveText('alpha')
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-selected', 'true')
      await expect(tinted(page)).toHaveCount(1)
      await expect(page.getByTestId('project-header-alpha')).toHaveAttribute('aria-current', 'page')
      await expect(page.getByTestId(`session-row-${a}`)).not.toHaveAttribute('aria-current', 'page')
      await expect(marked(page)).toHaveCount(1)

      await page.getByTestId('project-header-beta').click()
      await expect(page.getByTestId('project-view-name')).toHaveText('beta')
      await expect(page.getByTestId('project-beta')).toHaveAttribute('data-selected', 'true')
      await expect(page.getByTestId('project-header-beta')).toHaveAttribute('aria-current', 'page')
      await expect(tinted(page)).toHaveCount(1)
      await expect(marked(page)).toHaveCount(1)
    })

    test('opening an app of a project tints its group and marks the app’s row; an app in the user folder tints nothing', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha', '/tmp/beta'])
      const pid = await page.evaluate(
        () =>
          (Object.values((window as any).__store.getState().projects) as { id: string; name: string }[]).find(
            (p) => p.name === 'alpha',
          )!.id,
      )
      await page.evaluate(
        (projectId) =>
          (window as any).__mock.setExternalApps(
            [projectId, null].map((owner) => ({
              appId: 'slider',
              projectId: owner,
              dir: owner ? '/tmp/alpha/.centralu/apps/slider' : '/tmp/user-apps/slider',
              name: 'Slider',
              version: '0.1.0',
              description: null,
              home: 'home',
              trusted: true,
              status: 'stopped',
              error: null,
              warnings: [],
            })),
          ),
        pid,
      )

      await page.getByTestId(`app-row-${pid}/slider`).click()
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-selected', 'true')
      await expect(tinted(page)).toHaveCount(1)
      await expect(page.getByTestId(`app-row-${pid}/slider`)).toHaveAttribute('aria-current', 'page')
      await expect(page.getByTestId('project-header-alpha')).not.toHaveAttribute('aria-current', 'page')
      await expect(marked(page)).toHaveCount(1)

      await page.getByTestId('user-apps-list').getByRole('button', { name: /Slider/ }).click()
      await expect(tinted(page)).toHaveCount(0)
    })

    test('opening a session of a project tints its group and marks the session’s row, not the name row', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha', '/tmp/beta'])
      const a = await newSession(page, 'alpha')
      const b = await newSession(page, 'beta')

      await page.getByTestId(`session-row-${a}`).click()
      await expect(page.getByTestId('session-view')).toBeVisible()
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-selected', 'true')
      await expect(tinted(page)).toHaveCount(1)
      await expect(page.getByTestId(`session-row-${a}`)).toHaveAttribute('aria-current', 'page')
      await expect(page.getByTestId('project-header-alpha')).not.toHaveAttribute('aria-current', 'page')
      await expect(marked(page)).toHaveCount(1)

      await page.getByTestId(`session-row-${b}`).click()
      await expect(page.getByTestId('project-beta')).toHaveAttribute('data-selected', 'true')
      await expect(page.getByTestId(`session-row-${b}`)).toHaveAttribute('aria-current', 'page')
      await expect(tinted(page)).toHaveCount(1)
      await expect(marked(page)).toHaveCount(1)
    })

    test('the grid and the Assistant tint nothing, whichever project was open before them', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await newSession(page, 'alpha')
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-selected', 'true')

      await page.getByTestId('grid-button').click()
      await expect(page.getByTestId('grid-button')).toHaveAttribute('aria-pressed', 'true')
      await expect(tinted(page)).toHaveCount(0)
      await expect(marked(page)).toHaveCount(0)

      await page.getByTestId('project-header-alpha').click()
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-selected', 'true')
      await page.getByTestId('assistant-button').click()
      await expect(page.getByTestId('assistant-button')).toHaveAttribute('aria-pressed', 'true')
      await expect(tinted(page)).toHaveCount(0)
      await expect(marked(page)).toHaveCount(0)
    })

    test('a session with no project tints nothing, though a project was open just before it', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const worker = await newSession(page, 'alpha')
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-selected', 'true')

      const coordinator = await page.evaluate((memberId) => {
        const m = (window as any).__mock
        const id = 'coord-plain-1'
        const session = {
          ...m.heldSessions.get(memberId),
          id,
          projectId: null,
          kind: 'coordinator',
          name: 'Coordinate the work',
          autoNamed: false,
          worktree: null,
          parentSessionId: null,
          scopeSessionIds: [memberId],
        }
        m.heldSessions.set(id, session)
        m.emit({ type: 'session_created', sessionId: id, session })
        return id
      }, worker)
      await page.keyboard.press('Meta+k')
      await expect(page.getByTestId('sidebar')).not.toContainText('Coordinate the work')
      await page.getByTestId('palette-input').fill('Coordinate the work')
      await page.getByTestId('palette-item-session').click()
      await expect(page.getByTestId('session-view')).toBeVisible()
      expect(
        await page.evaluate(() => {
          const s = (window as any).__store.getState()
          return { view: s.view, id: s.focusedSessionId, project: s.sessions[s.focusedSessionId].projectId }
        }),
      ).toEqual({ view: 'focus', id: coordinator, project: null })

      await expect(tinted(page)).toHaveCount(0)
      await expect(page.getByTestId(`session-row-${worker}`)).not.toHaveAttribute('aria-current', 'page')
    })

    test('a user-folder app’s own sessions stand under its row; a session no app claims has none', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const builder = await page.evaluate(async () => {
        const m = (window as any).__mock
        m.setExternalApps([
          { appId: 'timer', projectId: null, dir: '/mock/data/apps/timer', name: 'Timer', version: '0.1.0', description: null, home: 'show', trusted: true, status: 'stopped', error: null, warnings: [] },
        ])
        const made = await m.agents.createSession({ projectId: (await m.projects.list())[0].id, cwd: '/mock/data/apps/timer', tool: 'claude', permissionPreset: 'auto' })
        const session = { ...m.heldSessions.get(made.id), id: 'timer-builder-1', projectId: null, appId: 'timer', name: 'Timer · builder', autoNamed: false }
        m.heldSessions.set(session.id, session)
        m.emit({ type: 'session_created', sessionId: session.id, session })
        return session.id as string
      })
      const [agent, foreman, stray] = await page.evaluate((base) => {
        const m = (window as any).__mock
        const plant = (id: string, extra: Record<string, unknown>) => {
          const session = { ...m.heldSessions.get(base), id, projectId: null, autoNamed: false, roleAppend: null, ...extra }
          m.heldSessions.set(id, session)
          m.emit({ type: 'session_created', sessionId: id, session })
          return id
        }
        return [
          plant('timer-agent-1', { appId: 'timer', name: 'Timer · agent 10:00', state: 'waiting_approval', waitingSince: Date.now() }),
          plant('control-foreman-1', { appId: 'control', kind: 'coordinator', name: 'Left by control', scopeSessionIds: [base] }),
          plant('gone-agent-1', { appId: 'gone', name: 'Gone · agent 09:00' }),
        ]
      }, builder)

      const list = page.getByTestId('user-apps-list')
      await expect(list.getByTestId(`app-session-row-${builder}`)).toContainText('Timer · builder')
      await expect(list.getByTestId(`app-session-row-${agent}`)).toContainText('Timer · agent 10:00')
      await expect(list.getByTestId(`app-session-row-${agent}`).getByTestId('tool-mark-claude')).toHaveAttribute('data-state', 'waiting_approval')
      expect(await list.locator(':scope > li > button').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))).toEqual([
        'app-row-_user/timer',
        `app-session-row-${builder}`,
        `app-session-row-${agent}`,
      ])
      for (const id of [foreman, stray]) await expect(page.getByTestId(`app-session-row-${id}`)).toHaveCount(0)
      await expect(page.getByTestId('sidebar')).not.toContainText('Left by control')
      await expect(page.getByTestId('sidebar')).not.toContainText('No add-on')

      await list.getByTestId(`app-session-row-${agent}`).click()
      await expect(page.getByTestId('session-view')).toBeVisible()
      await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(agent)
      await expect(list.getByTestId(`app-session-row-${agent}`)).toHaveAttribute('aria-current', 'page')
      await expect(tinted(page)).toHaveCount(0)
      await expect(marked(page)).toHaveCount(1)
    })

    test('a project app owns its sessions while removed-app and ordinary session trees stay in the project list', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('trust-ask-yes-alpha').click()
      const projectId = await page.evaluate(
        () =>
          (Object.values((window as any).__store.getState().projects) as { id: string; name: string }[]).find(
            (project) => project.name === 'alpha',
          )!.id,
      )
      const ordinary = await newSession(page, 'alpha')
      const builder = await page.evaluate(
        ([pid, base]) => {
          const m = (window as any).__mock
          m.setExternalApps([
            { appId: 'timer', projectId: pid, dir: '/tmp/alpha/.centralu/apps/timer', name: 'Timer', version: '0.1.0', description: null, home: 'show', trusted: true, status: 'stopped', error: null, warnings: [] },
          ])
          const session = { ...m.heldSessions.get(base), id: 'timer-builder-1', appId: 'timer', name: 'Timer · builder', autoNamed: false }
          m.heldSessions.set(session.id, session)
          m.emit({ type: 'session_created', sessionId: session.id, session })
          return session.id as string
        },
        [projectId, ordinary],
      )
      const [appAgent, removedAppAgent, startedAgent, worktree, builderChild] = await page.evaluate(
        ([id, parent, builder]) => {
          const mock = (window as any).__mock
          const base = mock.heldSessions.get(parent)
          const plant = (sessionId: string, extra: Record<string, unknown>) => {
            const session = {
              ...base,
              id: sessionId,
              projectId: id,
              autoNamed: false,
              roleAppend: null,
              ...extra,
            }
            mock.heldSessions.set(sessionId, session)
            mock.emit({ type: 'session_created', sessionId, session })
            return sessionId
          }
          return [
            plant('timer-agent-1', {
              appId: 'timer',
              name: 'Timer · agent 10:00',
              state: 'waiting_approval',
              waitingSince: Date.now(),
            }),
            plant('gone-agent-1', { appId: 'gone', name: 'Gone · agent 09:00' }),
            plant('ordinary-child-1', { appId: null, name: 'Ordinary child', askedBy: parent }),
            plant('ordinary-worktree-1', { appId: null, name: 'Ordinary worktree', parentSessionId: parent }),
            plant('timer-child-1', { appId: 'timer', name: 'Timer · child', askedBy: builder }),
          ]
        },
        [projectId, ordinary, builder],
      )

      const project = page.getByTestId('project-alpha')
      const apps = project.getByTestId('project-apps-alpha')
      await expect(project.getByTestId(`session-row-${builder}`)).toHaveCount(0)
      await expect(apps.getByTestId(`app-session-row-${builder}`)).toContainText('Timer · builder')
      await expect(apps.getByTestId(`app-session-row-${appAgent}`)).toContainText('Timer · agent 10:00')
      await expect(apps.getByTestId(`app-row-${projectId}/timer`).getByTestId('app-row-hint')).toHaveText(
        'asks you',
      )
      await expect(project.getByTestId(`session-row-${removedAppAgent}`)).toContainText('Gone · agent 09:00')
      await expect(project.getByTestId(`session-row-${startedAgent}`).locator('xpath=ancestor::li[1]')).toHaveAttribute(
        'data-nested',
        'true',
      )
      await expect(project.getByTestId(`session-row-${worktree}`).locator('xpath=ancestor::li[1]')).toHaveAttribute(
        'data-nested',
        'true',
      )
      await expect(apps.getByTestId(`app-session-row-${builderChild}`).locator('xpath=ancestor::li[1]')).toHaveAttribute(
        'data-nested',
        '2',
      )

      await apps.getByTestId(`app-session-row-${appAgent}`).click()
      await expect(apps.getByTestId(`app-session-row-${appAgent}`)).toHaveAttribute('aria-current', 'page')
      await apps.getByTestId(`session-menu-${appAgent}`).click()
      await expect(page.getByTestId(`session-menu-open-${appAgent}`)).toContainText('Archive session…')
    })

    test('a finished project-app session does not mark its app as asking', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      await page.getByTestId('trust-ask-yes-alpha').click()
      const projectId = await page.evaluate(
        () => (Object.values((window as any).__store.getState().projects) as { id: string; name: string }[]).find((project) => project.name === 'alpha')!.id,
      )
      const base = await newSession(page, 'alpha')
      await page.evaluate(([id, base]) => {
        const mock = (window as any).__mock
        mock.setExternalApps([
          { appId: 'timer', projectId: id, dir: '/tmp/alpha/.centralu/apps/timer', name: 'Timer', version: '0.1.0', description: null, home: 'show', trusted: true, status: 'stopped', error: null, warnings: [] },
        ])
        const session = {
          ...mock.heldSessions.get(base),
          id: 'timer-finished-1',
          projectId: id,
          appId: 'timer',
          name: 'Timer · finished',
          state: 'waiting_input',
          pendingQuestions: [],
          pendingApproval: null,
        }
        mock.heldSessions.set(session.id, session)
        mock.emit({ type: 'session_created', sessionId: session.id, session })
      }, [projectId, base])

      await expect(page.getByTestId('app-session-row-timer-finished-1')).toContainText('Timer · finished')
      await expect(page.getByTestId(`app-row-${projectId}/timer`).getByTestId('app-row-hint')).toHaveCount(0)
    })

    test('a folded project that is open still shows its tint, on its name row', async ({ page }) => {
      await setup(page, ['/tmp/alpha', '/tmp/beta'])
      const a = await newSession(page, 'alpha')
      await page.getByTestId('project-fold-alpha').click()
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-folded', 'true')

      await page.getByTestId('project-header-alpha').click()
      await expect(page.getByTestId('project-view-name')).toHaveText('alpha')
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-folded', 'true')
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-selected', 'true')
      await expect(page.getByTestId('project-header-alpha')).toHaveAttribute('aria-current', 'page')

      await page.evaluate((id) => (window as any).__store.getState().focusSession(id, { reveal: false }), a)
      await expect(page.getByTestId('session-view')).toBeVisible()
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-folded', 'true')
      await expect(page.getByTestId(`session-row-${a}`)).toHaveCount(0)
      await expect(page.getByTestId('project-alpha')).toHaveAttribute('data-selected', 'true')
      await expect(page.getByTestId('project-header-alpha')).not.toHaveAttribute('aria-current', 'page')
    })

    test('marking the open project moves no row and spills nothing sideways, at the narrowest sidebar', async ({
      page,
    }) => {
      await setup(page, ['/tmp/alpha', '/tmp/beta'])
      const a = await newSession(page, 'alpha')
      await newSession(page, 'beta')
      await page.evaluate(() => (window as any).__store.getState().setSidebarWidth(0))
      await expect.poll(async () => Math.round((await page.getByTestId('sidebar').boundingBox())!.width)).toBe(180)

      await page.getByTestId('grid-button').click()
      await expect(tinted(page)).toHaveCount(0)
      const plain = await layout(page)
      expect(plain.overflow).toBe(0)

      await page.getByTestId('project-header-alpha').click()
      await expect(page.getByTestId('project-header-alpha')).toHaveAttribute('aria-current', 'page')
      expect(await layout(page)).toEqual(plain)

      await page.getByTestId(`session-row-${a}`).click()
      await expect(page.getByTestId(`session-row-${a}`)).toHaveAttribute('aria-current', 'page')
      expect(await layout(page)).toEqual(plain)
    })
  })
}
