import { test, expect } from '@playwright/test'
import { setup, newSession, pickSetting } from './fixtures/control.js'
import { columnsThrough } from './fixtures/columns.js'
import { openSessionDialog } from './fixtures/new-session.js'
import { tokenColor } from './fixtures/tokens.js'

test('Send key: with the default setting, Enter sends', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first instruction')

  const input = page.getByTestId('prompt-input')
  await input.fill('just enter')
  await input.press('Enter')
  await expect(input).toHaveValue('')
  await expect(page.getByTestId('msg-user').last()).toContainText('just enter')
})

test('Send key: once enabled, Enter inserts a newline and the modifier+Enter sends', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first instruction')

  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-appearance').click()
  await page.getByTestId('settings-send-with-mod-enter').check()
  await page.keyboard.press('Escape')

  const input = page.getByTestId('prompt-input')
  await input.fill('line one')
  await input.press('Enter')
  await expect(input).toHaveValue('line one\n')
  await input.pressSequentially('line two')
  await expect(page.getByTestId('msg-user').filter({ hasText: 'line one' })).toHaveCount(0)

  await input.press('Meta+Enter')
  await expect(input).toHaveValue('')
  await expect(page.getByTestId('msg-user').last()).toContainText('line two')

  await input.fill('with ctrl too')
  await input.press('Control+Enter')
  await expect(input).toHaveValue('')
  await expect(page.getByTestId('msg-user').last()).toContainText('with ctrl too')

  await page.reload()
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-appearance').click()
  await expect(page.getByTestId('settings-send-with-mod-enter')).toBeChecked()
})

test("Settings: the sessions' read-only tools have no switch and read as on", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  for (const tab of ['assistant', 'agents']) {
    await page.getByTestId(`settings-tab-${tab}`).click()
    await expect(page.getByTestId(`settings-tab-${tab}`)).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('settings-session-tools')).toHaveCount(0)
  }
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().prefs.sessionTools)).toBe(true)
})

test('Settings: auto from a linked computer starts on, and turning it off is remembered', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const open = async () => {
    await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
    await page.getByTestId('settings-tab-agents').click()
  }
  await open()
  await expect(page.getByTestId('settings-hub-auto')).toBeChecked()
  await page.getByTestId('settings-hub-auto').uncheck()
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().prefs.hubAuto)).toBe(false)

  await page.reload()
  await open()
  await expect(page.getByTestId('settings-hub-auto')).not.toBeChecked()
})

test("Settings: when agents compact starts on at 65%, moves in steps of 5, and turning Centralu's control off hides the shares", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const open = async () => {
    await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
    await page.getByTestId('settings-tab-agents').click()
  }
  const saved = () => page.evaluate(() => (window as any).__store.getState().prefs.autoCompact ?? null)
  await open()
  await expect(page.getByTestId('settings-auto-compact')).toBeChecked()
  const share = page.getByTestId('settings-auto-compact-share')
  await expect(share).toHaveValue('65')
  await expect(page.getByTestId('settings-auto-compact-share-value')).toHaveText('65% of the window')
  await share.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(saved).toEqual({ controlled: true, share: 0.7, idleShare: 0.4, nudge: true, nudgeFirst: 0.45, nudgeSecond: null })
  const idle = page.getByTestId('settings-auto-compact-idle-share')
  await expect(idle).toHaveValue('40')
  await expect(page.getByTestId('settings-auto-compact-idle-share-value')).toHaveText('40% of the window')
  await idle.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(saved).toEqual({ controlled: true, share: 0.7, idleShare: 0.45, nudge: true, nudgeFirst: 0.45, nudgeSecond: null })
  const first = page.getByTestId('settings-auto-compact-nudge-first')
  const second = page.getByTestId('settings-auto-compact-nudge-second')
  await expect(first).toHaveValue('45')
  await expect(second).toHaveValue('60')
  await expect(page.getByTestId('settings-auto-compact-nudge-second-value')).toHaveText('60% of the window')
  await expect(second).toHaveAttribute('max', '65')
  await second.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(saved).toEqual({ controlled: true, share: 0.7, idleShare: 0.45, nudge: true, nudgeFirst: 0.45, nudgeSecond: 0.65 })
  await page.getByTestId('settings-auto-compact-nudge').uncheck()
  await expect.poll(saved).toEqual({ controlled: true, share: 0.7, idleShare: 0.45, nudge: false, nudgeFirst: 0.45, nudgeSecond: 0.65 })
  await expect(first).toHaveCount(0)
  await page.getByTestId('settings-auto-compact-nudge').check()

  await page.getByTestId('settings-auto-compact').uncheck()
  await expect.poll(saved).toEqual({ controlled: false, share: 0.7, idleShare: 0.45, nudge: true, nudgeFirst: 0.45, nudgeSecond: 0.65 })
  await expect(share).toHaveCount(0)
  await expect(idle).toHaveCount(0)
  await expect(page.getByTestId('settings-auto-compact-nudge')).toHaveCount(0)

  await page.reload()
  await open()
  await expect(page.getByTestId('settings-auto-compact')).not.toBeChecked()
  await page.getByTestId('settings-auto-compact').check()
  await expect(share).toHaveValue('70')
})

test('Settings: under a low share the first reminder shows the one in force, 5 points under the second, and its slider cannot go past it', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
  await page.getByTestId('settings-tab-agents').click()
  const share = page.getByTestId('settings-auto-compact-share')
  const first = page.getByTestId('settings-auto-compact-nudge-first')
  const second = page.getByTestId('settings-auto-compact-nudge-second')
  await expect(first).toHaveValue('45')
  await expect(second).toHaveValue('55')
  await share.focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
  await expect(share).toHaveValue('50')
  await expect(second).toHaveValue('40')
  await expect(first).toHaveValue('35')
  await expect(first).toHaveAttribute('max', '35')
  await expect(page.getByTestId('settings-auto-compact-nudge-first-value')).toHaveText('35% of the window')
})

test('Settings: how deep agents may start agents is a slider from 1 to 3, starting at 1 and remembered (#867)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const open = async () => {
    await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
    await page.getByTestId('settings-tab-agents').click()
  }
  const saved = () => page.evaluate(() => (window as any).__store.getState().prefs.agentDepth ?? null)
  await open()
  const slider = page.getByRole('slider', { name: 'How deep agents may start agents' })
  const shown = page.getByTestId('settings-agent-depth-value')
  await expect(slider).toHaveValue('1')
  await expect(shown).toHaveText('1')
  await expect(page.getByText('At 1, only the sessions you start can start agents', { exact: false })).toBeVisible()
  await slider.focus()
  for (const [key, value] of [['ArrowRight', 2], ['ArrowRight', 3], ['ArrowRight', 3]] as const) {
    await page.keyboard.press(key)
    await expect.poll(saved).toBe(value)
    await expect(shown).toHaveText(String(value))
  }
  await page.reload()
  await open()
  await expect(slider).toHaveValue('3')
  await expect(shown).toHaveText('3')
  await slider.focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await expect.poll(saved).toBe(1)
  await expect(shown).toHaveText('1')
})

test('Settings: a model and effort per tool and difficulty for the agents a session starts (#729)', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const open = async () => {
    await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))
    await page.getByTestId('settings-tab-agents').click()
  }
  const chosen = () => page.evaluate(() => (window as any).__store.getState().prefs.agentModels ?? null)
  await open()
  const heavy = page.getByTestId('settings-agent-model-codex-heavy')
  await expect(heavy).toHaveValue('')
  await expect(page.getByTestId('settings-agent-model-codex-heavy-effort')).toHaveCount(0)
  await heavy.selectOption('gpt-5.6-terra')
  await expect.poll(chosen).toEqual({ codex: { heavy: { model: 'gpt-5.6-terra' } } })
  await page.getByTestId('settings-agent-model-codex-heavy-effort').selectOption('high')
  await expect.poll(chosen).toEqual({ codex: { heavy: { model: 'gpt-5.6-terra', effort: 'high' } } })

  await page.getByTestId('settings-agent-model-claude-light').selectOption({ label: 'Other…' })
  await page.getByTestId('settings-agent-model-claude-light-other').fill('opus-next')
  await page.getByTestId('settings-agent-model-claude-light-other').press('Enter')
  await expect.poll(chosen).toEqual({ codex: { heavy: { model: 'gpt-5.6-terra', effort: 'high' } }, claude: { light: { model: 'opus-next' } } })
  await page.getByTestId('settings-agent-model-claude-light-effort').selectOption('max')
  await expect.poll(chosen).toEqual({ codex: { heavy: { model: 'gpt-5.6-terra', effort: 'high' } }, claude: { light: { model: 'opus-next', effort: 'max' } } })
  const standard = page.getByTestId('settings-agent-model-claude-standard')
  await standard.selectOption({ label: 'Other…' })
  await page.getByTestId('settings-agent-model-claude-standard-other').blur()
  await expect(page.getByTestId('settings-agent-model-claude-standard-other')).toHaveCount(0)
  await expect(standard).toHaveValue('')
  const widths = await page.locator('[data-testid^="settings-agent-model-"]:not([data-testid$="-effort"]):not([data-testid$="-other"])').evaluateAll((els) => [...new Set(els.filter((e) => e.tagName === 'SELECT').map((e) => e.getBoundingClientRect().width))])
  expect(widths).toHaveLength(1)

  await page.reload()
  await open()
  await expect(heavy).toHaveValue('gpt-5.6-terra')
  await expect(page.getByTestId('settings-agent-model-codex-heavy-effort')).toHaveValue('high')
  await expect(page.getByTestId('settings-agent-model-claude-light')).toHaveValue('opus-next')
  await expect(page.getByTestId('settings-agent-model-claude-light-effort')).toHaveValue('max')
  await heavy.selectOption('gpt-5.6-terra-mini')
  await expect.poll(chosen).toEqual({ codex: { heavy: { model: 'gpt-5.6-terra-mini' } }, claude: { light: { model: 'opus-next', effort: 'max' } } })
  await heavy.selectOption('')
  await expect.poll(chosen).toEqual({ codex: {}, claude: { light: { model: 'opus-next', effort: 'max' } } })
})

test('Settings: the composer stays inside the window even at the maximum text size', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await page.keyboard.press('Meta+k')
  await page.getByTestId('palette-input').fill('settings')
  await page.getByTestId('palette-item-action').click()
  await page.getByTestId('settings-tab-appearance').click()
  await page.getByTestId('settings-scale-4').click()
  await page.keyboard.press('Escape')

  const viewport = page.viewportSize()!
  const bottomEdge = async () => {
    const box = await page.getByTestId('prompt-input').boundingBox()
    return box ? box.y + box.height : Number.POSITIVE_INFINITY
  }
  await expect.poll(bottomEdge).toBeLessThanOrEqual(viewport.height + 1)
  await page.keyboard.press('Meta+k')
  await page.getByTestId('palette-input').fill('settings')
  await page.getByTestId('palette-item-action').click()
  await page.getByTestId('settings-tab-appearance').click()
  await page.getByTestId('settings-scale-0').click()
  await page.keyboard.press('Escape')
  await expect.poll(bottomEdge).toBeLessThanOrEqual(viewport.height + 1)
})

test("Settings: changing the text size does not change the grid's column count", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 })
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'one')
  await newSession(page, 'alpha', 'two')
  await page.evaluate(() => {
    const store = (window as never as { __store: any }).__store
    const ids = Object.keys(store.getState().sessions)
    store.getState().setGridPanels(ids.map((sessionId: string) => ({ kind: 'session', sessionId })))
  })
  await page.getByTestId('grid-button').click()

  const colsOf = () =>
    page.evaluate(
      () =>
        getComputedStyle(
          document.querySelector<HTMLElement>('[data-testid="grid"] div.grid')!,
        ).gridTemplateColumns.split(' ').length,
    )
  const before = await colsOf()
  expect(before).toBe(2)

  await page.keyboard.press('Meta+k')
  await page.getByTestId('palette-input').fill('settings')
  await page.getByTestId('palette-item-action').click()
  await page.getByTestId('settings-tab-appearance').click()
  const counts = await columnsThrough(page, '[data-testid="grid"] div.grid', async () => {
    await page.getByTestId('settings-scale-4').click()
    await page.keyboard.press('Escape')
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--text-zoom'))).toBe('1.25')
  })

  expect(counts).toEqual([2])
  expect(await colsOf()).toBe(2)
})

test('Settings: viewing and deleting approval rules', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    ;(window as any).__mock.rulesList = [
      { id: 1, scope: 'session', matcher: 'npm test*', decision: 'allow', createdAt: Date.now() },
    ]
  })
  await newSession(page, 'alpha', 'task')

  await page.keyboard.press('Meta+k')
  await page.getByTestId('palette-input').fill('settings')
  await page.getByTestId('palette-item-action').click()

  await page.getByTestId('settings-tab-permissions').click()
  await expect(page.getByTestId('rules-list')).toContainText('npm test*')
  await expect(page.getByTestId('delete-rule-1')).toHaveCSS('background-color', await tokenColor(page, '--danger-fill'))
  await page.getByTestId('delete-rule-1').click()
  await expect(page.getByTestId('rules-empty')).toBeVisible()
})

test('Settings: an approval rule row shows which project or session it belongs to (#183)', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha', '/tmp/beta'] })
  await newSession(page, 'alpha', 'task')
  await page.evaluate(() => {
    const st = (window as any).__store.getState()
    const id = (name: string) =>
      Object.values(st.projects as Record<string, any>).find((p) => p.name === name)!.id
    ;(window as any).__mock.rulesList = [
      {
        id: 1,
        scope: 'project',
        matcher: 'pnpm test',
        decision: 'allow',
        createdAt: 1,
        projectId: id('alpha'),
        sessionId: null,
      },
      {
        id: 2,
        scope: 'project',
        matcher: 'pnpm test',
        decision: 'allow',
        createdAt: 2,
        projectId: id('beta'),
        sessionId: null,
      },
      {
        id: 3,
        scope: 'session',
        matcher: 'git push',
        decision: 'allow',
        createdAt: 3,
        projectId: null,
        sessionId: st.focusedSessionId,
      },
    ]
    st.toggleSettings(true)
  })
  await page.getByTestId('settings-tab-permissions').click()

  await expect(page.getByTestId('rule-owner-1')).toHaveText('alpha')
  await expect(page.getByTestId('rule-owner-2')).toHaveText('beta')
  await expect(page.getByTestId('rule-owner-3')).toHaveText('task')
})

test('Settings: turning off a notification policy is persisted', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.evaluate(() => (window as any).__store.getState().toggleSettings(true))

  await page.getByTestId('notify-approval').uncheck()
  await expect.poll(() => page.evaluate(() => (window as any).__mock.uiPrefs.notifyPolicy?.approval)).toBe(false)
  expect(await page.evaluate(() => (window as any).__mock.workspaceSnapshot?.notifyPolicy)).toBeUndefined()

  await expect(page.getByTestId('notify-done')).toHaveCount(0)
  await expect(page.getByTestId('notify-error')).toHaveCount(0)
  await expect(page.getByTestId('notify-allDone')).toHaveCount(0)

  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+k')
  await page.getByTestId('palette-input').fill('keyboard shortcuts')
  await page.getByTestId('palette-item-action').click()
  await expect(page.getByTestId('shortcut-list')).toContainText('⌘⇧1~4')
})

test("The session's settings say when Centralu has not read the model's window to set where the agent compacts, and say nothing when its control is off", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.getByTestId('settings-open').click()
  const note = page.getByTestId('settings-auto-compact-note')
  await expect(note).toContainText("has not read this model's window yet")

  const fail = (message: string) =>
    page.evaluate((m) => {
      ;(window as any).__store.getState().platform.agents.autoCompact = async () => {
        throw new Error(m)
      }
    }, message)
  await page.keyboard.press('Escape')
  await fail('connection lost')
  await page.getByTestId('settings-open').click()
  await expect(note).toContainText('Could not read where this session compacts (connection lost)')

  await page.evaluate(() => (window as any).__store.getState().setPrefs({ autoCompact: { controlled: false } }))
  await expect(note).toHaveCount(0)
})

test('The model list comes from what the tool reports, and effort only appears for models that support it', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  const menu = page.getByTestId('settings-menu')

  await page.getByTestId('settings-open').click()
  await expect(menu).toContainText('Fable')

  await menu.getByTestId('settings-model-haiku').click()
  await expect(menu).toBeVisible()
  await expect(menu).not.toContainText('Effort')

  await menu.getByTestId('settings-model-fable').click()
  await expect(menu).toContainText('Effort')
  await menu.getByTestId('settings-effort-xhigh').click()
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()

  const settings = await page.evaluate(() => {
    const s = (window as any).__store.getState()
    return s.sessions[s.focusedSessionId]
  })
  expect(settings.model).toBe('fable')
  expect(settings.effort).toBe('xhigh')
})

test('Opening the menu reads the model list again after a read that failed or came back empty, and not after one that worked', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const w = window as never as { __mock: any; __reads: number; __answer: 'refused' | 'empty' | 'list' }
    const real = w.__mock.agents.models.bind(w.__mock.agents)
    w.__reads = 0
    w.__answer = 'refused'
    w.__mock.agents.models = async (...a: unknown[]) => {
      w.__reads++
      if (w.__answer === 'refused') return { supported: false, reason: 'A running session is required to list models', models: [] }
      if (w.__answer === 'empty') return { supported: true, models: [] }
      return real(...a)
    }
  })
  await newSession(page, 'alpha', 'task')
  const button = page.getByTestId('settings-open')
  const fable = page.getByTestId('settings-model-fable')
  const reads = () => page.evaluate(() => (window as any).__reads as number)
  const openWith = async (answer: string) => {
    await page.evaluate((a) => ((window as any).__answer = a), answer)
    const before = await reads()
    await button.click()
    await expect(page.getByTestId('settings-menu')).toBeVisible()
    return before
  }
  const close = async () => {
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-menu')).toBeHidden()
  }

  await expect(button).toHaveAttribute('title', /A running session is required/)
  const refused = await openWith('empty')
  await expect.poll(reads).toBe(refused + 1)
  await expect(button).not.toHaveAttribute('title', /Could not load/)
  await close()

  const empty = await openWith('list')
  await expect(fable).toBeVisible()
  expect(await reads()).toBe(empty + 1)
  await close()

  const listed = await openWith('list')
  await expect(fable).toBeVisible()
  expect(await reads()).toBe(listed)
})

test('A model held by its full id shows as the list entry, and one not in the list says so and keeps its efforts', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const w = window as never as { __mock: any }
    const real = w.__mock.agents.models.bind(w.__mock.agents)
    w.__mock.agents.models = async ({ tool }: { tool: string }) => {
      const r = await real({ tool })
      return { ...r, models: r.models.map((m: { id: string }) => (m.id === 'opus' ? { ...m, resolved: 'claude-opus-5-5' } : m)) }
    }
  })
  await newSession(page, 'alpha', 'task')
  const setModel = (model: string) =>
    page.evaluate((m) => {
      const s = (window as any).__store.getState()
      return s.updateSessionSettings(s.focusedSessionId, { model: m })
    }, model)
  const menu = page.getByTestId('settings-menu')

  await setModel('claude-opus-5-5')
  await page.getByTestId('settings-open').click()
  await expect(menu.getByTestId('settings-model-opus')).toHaveAttribute('aria-checked', 'true')
  await expect(menu.getByTestId('settings-model-claude-opus-5-5')).toHaveCount(0)
  await expect(menu.getByTestId('settings-effort-high')).toBeVisible()
  await expect(page.getByTestId('settings-open')).toContainText('Opus')
  await expect(menu.getByTestId('settings-model-opus')).toHaveAttribute('title', 'Opus · pinned claude-opus-5-5')

  await setModel('claude-nova-9')
  const unlisted = menu.getByTestId('settings-model-claude-nova-9')
  await expect(unlisted).toContainText('claude-nova-9 (not in list)')
  await expect(unlisted).toHaveAttribute('title', "Claude Code's list of models does not hold this one")
  await expect(unlisted).toHaveAttribute('aria-checked', 'true')
  await expect(menu.getByTestId('settings-effort-high')).toBeVisible()
})

test('A model the list cannot be said to lack reads as itself when no row of the list carries resolved', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')
  await page.evaluate(() => {
    const s = (window as any).__store.getState()
    return s.updateSessionSettings(s.focusedSessionId, { model: 'claude-nova-9' })
  })
  await page.getByTestId('settings-open').click()
  await expect(page.getByTestId('settings-model-claude-nova-9')).toHaveText(/^✓claude-nova-9$/)
})

test('Speed (Fast) only appears for models that offer a tier, and the chosen value stays on the session', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('tool-option-codex').click()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()

  const menu = page.getByTestId('settings-menu')
  await pickSetting(page, 'settings-model-gpt-5.6-terra')
  await expect(menu).toContainText('Speed')
  await menu.getByTestId('settings-tier-priority').click()

  const tier = await page.evaluate(() => {
    const s = (window as any).__store.getState()
    return s.sessions[s.focusedSessionId].serviceTier
  })
  expect(tier).toBe('priority')

  await pickSetting(page, 'settings-model-gpt-5.6-terra-mini')
  await expect(menu).toBeVisible()
  await expect(menu).not.toContainText('Speed')
  const tier2 = await page.evaluate(() => {
    const s = (window as any).__store.getState()
    return s.sessions[s.focusedSessionId].serviceTier
  })
  expect(tier2).toBeNull()
})

test('Switching models resets the reasoning effort', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await pickSetting(page, 'settings-model-fable')
  await pickSetting(page, 'settings-effort-max')
  await pickSetting(page, 'settings-model-sonnet')

  const effort = await page.evaluate(() => {
    const s = (window as any).__store.getState()
    return s.sessions[s.focusedSessionId].effort
  })
  expect(effort).toBeNull()
})

test('The chosen model and permission stay visible even after restarting the app', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'task')

  await pickSetting(page, 'settings-model-fable')
  await pickSetting(page, 'settings-effort-high')
  await pickSetting(page, 'settings-preset-auto')
  await expect(page.getByTestId('settings-open')).toHaveText(/Fable · high · Auto/)

  await page.evaluate(async () => {
    const w = window as any
    await w.__store.getState().attach(w.__mock)
  })

  await expect(page.getByTestId('settings-open')).toHaveText(/Fable · high · Auto/)
})

test('The session settings menu cannot switch agents — creating a new one covers that', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await page.getByTestId('settings-open').click()
  await expect(page.getByTestId('settings-menu')).toBeVisible()
  await expect(page.getByTestId('settings-menu')).toContainText('Permissions')
  await expect(page.getByTestId('settings-tool-codex')).toHaveCount(0)
  await expect(page.getByTestId('settings-menu')).not.toContainText('starts a fresh conversation')
})

test('Settings are split into tabs, and only one tab shows at a time', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('open-settings').click()

  await expect(page.getByTestId('notify-approval')).toBeVisible()
  await expect(page.getByTestId('settings-send-with-mod-enter')).toBeHidden()

  await page.getByTestId('settings-tab-appearance').click()
  await expect(page.getByTestId('settings-send-with-mod-enter')).toBeVisible()
  await expect(page.getByTestId('notify-approval')).toBeHidden()

  await page.getByTestId('settings-tab-permissions').click()
  await expect(page.getByTestId('rules-empty')).toBeVisible()
  await expect(page.getByTestId('settings-send-with-mod-enter')).toBeHidden()
})

test('Settings opens directly from the top bar', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('open-settings').click()
  await expect(page.getByTestId('settings')).toBeVisible()
})

test('Permission preset names are never squeezed out by their descriptions', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first instruction')
  await page.getByTestId('settings-open').click()
  await expect(page.getByTestId('settings-menu')).toBeVisible()
  for (const v of ['ask', 'auto']) {
    const label = page.getByTestId(`settings-preset-${v}`).locator('span').nth(1)
    await expect(label, v).not.toBeEmpty()
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth), `${v} label clipped`).toBe(true)
  }
})

test('A new session in a trusted project starts under auto, and the person can still pick another', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'first instruction')
  await page.getByTestId('settings-open').click()
  await expect(page.getByTestId('settings-preset-auto')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('settings-preset-ask')).toHaveAttribute('aria-checked', 'false')
  expect((await page.evaluate(() => [...(window as any).__mock.heldSessions.values()]))[0]).toMatchObject({ permissionPreset: 'auto' })
  await pickSetting(page, 'settings-preset-ask')
  expect((await page.evaluate(() => [...(window as any).__mock.heldSessions.values()]))[0]).toMatchObject({ permissionPreset: 'ask' })
})

test('Checkboxes do not use native rendering — active and inactive windows produce the same pixels', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('open-settings').click()
  const box = page.getByTestId('notify-approval')
  await expect(box).toBeVisible()
  expect(await box.evaluate((el) => getComputedStyle(el).appearance)).toBe('none')
  expect(await box.evaluate((el) => getComputedStyle(el, '::after').borderRightWidth)).not.toBe('0px')
})

test("Switching sessions does not leave the previous tool's model list behind", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'claude session')
  const claudeId = await page.evaluate(
    () => (window as never as { __store: any }).__store.getState().focusedSessionId,
  )

  await openSessionDialog(page, 'alpha')
  await page.getByTestId('tool-option-codex').click()
  await page.getByTestId('create-session-confirm').click()
  await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  await page.getByTestId('settings-open').click()
  await expect(page.getByTestId('settings-menu').getByTestId('settings-model-gpt-5.6-terra')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.evaluate(() => {
    const w = window as never as { __mock: any; __releaseModels?: () => void }
    const real = w.__mock.agents.models.bind(w.__mock.agents)
    w.__mock.agents.models = async ({ tool }: { tool: string }) => {
      await new Promise<void>((r) => {
        w.__releaseModels = r
      })
      return real({ tool })
    }
  })

  await page.evaluate(
    (id: string) => (window as never as { __store: any }).__store.getState().focusSession(id),
    claudeId,
  )
  await expect(page.getByTestId('session-name')).toHaveText('claude session')
  await page.getByTestId('settings-open').click()
  const menu = page.getByTestId('settings-menu')
  await expect(menu.getByTestId('settings-model-gpt-5.6-terra')).toHaveCount(0)

  await page.evaluate(() => (window as never as { __releaseModels?: () => void }).__releaseModels?.())
  await expect(menu.getByTestId('settings-model-haiku')).toBeVisible()
})

test('Settings: a pick-one row moves with the arrow keys, and Tab leaves it in one press', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-appearance').click()
  const group = page.getByRole('radiogroup', { name: 'Line height' })
  const radios = group.getByRole('radio')
  const count = await radios.count()
  expect(count).toBeGreaterThan(2)
  const picked = await radios.evaluateAll((els) => els.findIndex((e) => e.getAttribute('aria-checked') === 'true'))
  expect(picked).toBeGreaterThanOrEqual(0)
  await expect(group.locator('[tabindex="0"]')).toHaveCount(1)
  await radios.nth(picked).click()

  const next = (picked + 1) % count
  await page.keyboard.press('ArrowRight')
  await expect(radios.nth(next)).toHaveAttribute('aria-checked', 'true')
  await expect(radios.nth(next)).toBeFocused()
  await expect(radios.nth(picked)).toHaveAttribute('aria-checked', 'false')

  await page.keyboard.press('ArrowLeft')
  await expect(radios.nth(picked)).toHaveAttribute('aria-checked', 'true')
  await expect(radios.nth(picked)).toBeFocused()

  await page.keyboard.press('End')
  await expect(radios.nth(count - 1)).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Home')
  await expect(radios.nth(0)).toHaveAttribute('aria-checked', 'true')

  await page.keyboard.press('Tab')
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="radiogroup"][aria-label="Line height"]'))).toBe(false)
})
