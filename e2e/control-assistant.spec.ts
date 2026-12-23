import { test, expect, type Page } from '@playwright/test'
import { setup, newSession, emitEvent } from './fixtures/control.js'

test('While disconnected, the Assistant screen says so — questions cannot be clicked', async ({
  page,
}) => {
  await setup(page, { projects: [] })
  await expect(page.getByTestId('assistant-suggestions')).toBeVisible()
  await expect(page.getByTestId('suggest-capabilities')).toBeEnabled()

  await page.evaluate(() => (window as never as { __mock: any }).__mock.setConnectionState('disconnected'))

  await expect(page.getByTestId('assistant-offline')).toBeVisible()
  await expect(page.getByTestId('suggest-capabilities')).toBeDisabled()
  await expect(page.getByTestId('assistant-pick-folder')).toBeDisabled()

  await page.evaluate(() => (window as never as { __mock: any }).__mock.setConnectionState('connected'))
  await expect(page.getByTestId('assistant-offline')).toBeHidden()
  await expect(page.getByTestId('suggest-capabilities')).toBeEnabled()
})

test('The Assistant sits above the grid and opens on click', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })

  const orc = page.getByTestId('assistant-button')
  const cc = page.getByTestId('grid-button')
  await expect(orc).toBeVisible()

  const a = (await orc.boundingBox())!
  const b = (await cc.boundingBox())!
  expect(a.y).toBeLessThan(b.y)

  await orc.click()
  await expect(orc).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('assistant-empty')).toBeVisible()
  await expect(page.getByTestId('grid')).toBeHidden()

  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('session-view')).toBeVisible()
})

test('Before the Assistant exists, /usage opens its screen and the box grows with its text', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('assistant-button').click()
  const input = page.getByTestId('assistant-input')
  await expect(input).toBeVisible()

  const oneLine = (await input.boundingBox())!.height
  await input.fill('line one\nline two\nline three\nline four')
  expect((await input.boundingBox())!.height).toBeGreaterThan(oneLine + 20)

  await input.fill('/usage')
  await input.press('Enter')
  await expect(page.getByTestId('usage-drop')).toBeVisible()
  await expect(page.getByTestId('assistant-empty')).toBeVisible()
  await expect(input).toHaveValue('')
  expect(await page.evaluate(() => (window as any).__store.getState().assistantId)).toBeFalsy()
})

test('neither the grid nor the Assistant button carries a badge', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })

  await expect(page.getByTestId('grid-button')).toBeVisible()
  await expect(page.getByTestId('assistant-button')).toHaveText('Assistant')
  await expect(page.getByTestId('grid-experimental')).toHaveCount(0)
  await expect(page.getByTestId('assistant-experimental')).toHaveCount(0)
})

test('While viewing the Assistant, no session appears selected in the sidebar', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)

  const row = page.getByTestId(`session-row-${id}`)
  await row.click()
  const selected = (await row.getAttribute('class')) ?? ''

  await page.getByTestId('assistant-button').click()
  await expect(page.getByTestId('assistant-button')).toHaveAttribute('aria-pressed', 'true')
  expect(await row.getAttribute('class')).not.toBe(selected)

  await row.click()
  expect(await row.getAttribute('class')).toBe(selected)
})

test("The Assistant's session never joins the project list", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')
  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('session-view')).toBeVisible()

  const orcId = await page.evaluate(() => (window as any).__store.getState().assistantId)
  expect(orcId).toBeTruthy()
  await expect(page.getByTestId(`session-row-${orcId}`)).toHaveCount(0)
})

test('In the Assistant, @ picks a session', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'readme owner')
  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('session-view')).toBeVisible()

  await page.getByTestId('prompt-input').fill('@readme')
  const menu = page.getByTestId('autocomplete')
  await expect(menu).toBeVisible()
  await expect(menu).toContainText('readme')
  await expect(menu).toContainText('alpha')
})

test("The Assistant's agent is switched from settings", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  const orcId = await page.evaluate(() => (window as any).__store.getState().assistantId)

  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-assistant').click()
  await expect(page.getByTestId('assistant-tool-claude')).toHaveAttribute('aria-checked', 'true')

  await page.getByTestId('assistant-tool-codex').click()
  await expect(page.getByTestId('assistant-switch-confirm')).toContainText(
    'Details it remembers may be lost',
  )
  expect(await page.evaluate((s) => (window as any).__store.getState().sessions[s].tool, orcId)).toBe(
    'claude',
  )

  await page.getByTestId('assistant-switch-confirm').getByRole('button', { name: 'Cancel' }).click()
  expect(await page.evaluate((s) => (window as any).__store.getState().sessions[s].tool, orcId)).toBe(
    'claude',
  )

  await page.getByTestId('assistant-tool-codex').click()
  await page.getByTestId('assistant-switch-confirm-btn').click()
  await expect
    .poll(async () => page.evaluate((s) => (window as any).__store.getState().sessions[s].tool, orcId))
    .toBe('codex')

  const ext = await page.evaluate(
    (s) => [...(window as any).__mock.heldSessions.values()].find((x: any) => x.id === s)?.externalId,
    orcId,
  )
  expect(ext).toBeNull()
})

test("Someone who opens settings first can still switch the Assistant's agent", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  const orcId = await page.evaluate(() => (window as any).__store.getState().assistantId)

  await page.evaluate(() => (window as any).__store.setState({ assistantId: null }))

  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-assistant').click()
  await expect(page.getByTestId('assistant-tool-claude')).toHaveAttribute('aria-checked', 'true')

  await page.getByTestId('assistant-tool-codex').click()
  await page.getByTestId('assistant-switch-confirm-btn').click()

  await expect
    .poll(async () => page.evaluate((s) => (window as any).__store.getState().sessions[s].tool, orcId))
    .toBe('codex')
})

const settingsAssistant = async (page: Page) => {
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-tab-assistant').click()
}
const checked = (page: Page, tool: string) => expect(page.getByTestId(`assistant-tool-${tool}`))

test('A switch the host refuses leaves the mark on the agent that is still running', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  const orcId = await page.evaluate(() => (window as any).__store.getState().assistantId)
  await page.evaluate(() => {
    const w = window as any
    w.__store.setState({ assistantId: null })
    w.__mock.agents.switchTool = async () => {
      throw new Error('Codex is not installed')
    }
  })
  await settingsAssistant(page)
  await checked(page, 'claude').toHaveAttribute('aria-checked', 'true')

  await page.getByTestId('assistant-tool-codex').click()
  await page.getByTestId('assistant-switch-confirm-btn').click()
  await expect(page.getByTestId('toast')).toContainText('Codex is not installed')
  await checked(page, 'claude').toHaveAttribute('aria-checked', 'true')
  await checked(page, 'codex').toHaveAttribute('aria-checked', 'false')
  expect(await page.evaluate((s) => (window as any).__store.getState().sessions[s].tool, orcId)).toBe('claude')
})

test('Before the Assistant has a session, the choice made in settings moves the mark and is still there on reopening', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await settingsAssistant(page)
  await checked(page, 'claude').toHaveAttribute('aria-checked', 'true')

  await page.getByTestId('assistant-tool-codex').click()
  await page.getByTestId('assistant-switch-confirm-btn').click()
  await checked(page, 'codex').toHaveAttribute('aria-checked', 'true')
  expect(await page.evaluate(() => (window as any).__mock.assistantTool)).toBe('codex')

  await page.keyboard.press('Escape')
  await settingsAssistant(page)
  await checked(page, 'codex').toHaveAttribute('aria-checked', 'true')
  await checked(page, 'claude').toHaveAttribute('aria-checked', 'false')
})

test('When the look for the Assistant fails, settings say so and record no choice the host would ignore', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.evaluate(() => {
    const w = window as any
    w.__mock.assistant.peek = async () => {
      throw new Error('The host did not answer')
    }
    w.__recorded = 0
    const configure = w.__mock.assistant.configure
    w.__mock.assistant.configure = ({ tool }: { tool: string }) => {
      w.__recorded++
      return configure({ tool })
    }
  })
  await settingsAssistant(page)
  await expect(page.getByTestId('assistant-peek-failed')).toContainText('The host did not answer')

  await page.getByTestId('assistant-tool-codex').click()
  await page.getByTestId('assistant-switch-confirm-btn').click()
  await expect(page.getByTestId('toast')).toContainText('The host did not answer')
  expect(await page.evaluate(() => (window as any).__recorded)).toBe(0)
  await checked(page, 'codex').toHaveAttribute('aria-checked', 'false')
})

test('A message inserted by someone else also appears in the conversation', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await emitEvent(page, 0, { type: 'user_message', seq: 991, text: 'work the Assistant assigned' })
  await expect(page.getByTestId('chat-stream')).toContainText('work the Assistant assigned')
})

test('A parent\'s mid-turn message appears once in the working child with its origin, and survives a restore', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'long job')
  await emitEvent(page, 0, { type: 'state_change', state: 'working' })
  await emitEvent(page, 0, {
    type: 'user_message', seq: 991, text: 'Use Chromium while you keep working.',
    from: { sessionId: 'parent-session', name: 'parent session' },
  })
  await expect(page.getByTestId('msg-user-from')).toHaveCount(1)
  await expect(page.getByTestId('msg-user-from')).toContainText('parent session')
  await expect(page.getByText('Use Chromium while you keep working.', { exact: true })).toHaveCount(1)
  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await page.evaluate((sid: string) => {
    const store = (window as never as { __store: any }).__store
    store.setState({ chat: { ...store.getState().chat, [sid]: undefined } })
    return store.getState().loadHistory(sid)
  }, id)
  await expect(page.getByTestId('msg-user-from')).toHaveCount(1)
  await expect(page.getByTestId('msg-user-from')).toContainText('parent session')
  await expect(page.getByText('Use Chromium while you keep working.', { exact: true })).toHaveCount(1)
})

test('A message instructed by the Assistant carries an origin label, and it survives a restore', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await emitEvent(page, 0, {
    type: 'user_message',
    seq: 991,
    text: 'clean up the release notes',
    from: { sessionId: 'orc-x', name: 'coordinator session' },
  })
  await expect(page.getByTestId('msg-user-from')).toContainText('coordinator session')

  const id = await page.evaluate(() => (window as any).__store.getState().focusedSessionId)
  await page.evaluate((sid: string) => {
    const store = (window as never as { __store: any }).__store
    store.setState({ chat: { ...store.getState().chat, [sid]: undefined } })
    return store.getState().loadHistory(sid)
  }, id)
  await expect(page.getByTestId('msg-user-from')).toContainText('coordinator session')
})

test("An instructed message is not absorbed even when the person's identical sentence is pending", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'work')

  await page.getByTestId('prompt-input').fill('the same sentence')
  await page.getByTestId('send').click()
  await emitEvent(page, 0, {
    type: 'user_message',
    seq: 993,
    text: 'the same sentence',
    from: { sessionId: 'orc-x', name: 'coordinator session' },
  })

  await expect(page.getByTestId('msg-user-from')).toBeVisible()
  const counts = await page.evaluate(() => {
    const st = (window as any).__store.getState()
    const items = st.chat[st.focusedSessionId].filter((i: any) => i.kind === 'user' && i.text === 'the same sentence')
    return { total: items.length, marked: items.filter((i: any) => i.from).length }
  })
  expect(counts).toEqual({ total: 2, marked: 1 })
})

test('The Assistant is still the Assistant screen when entered via the inbox', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })

  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('show me the status')
  await page.getByTestId('assistant-input').press('Enter')
  const orc = await page.evaluate(
    () => [...(window as any).__mock.heldSessions.values()].find((s: any) => s.projectId === null).id,
  )
  await page.evaluate((id: string) => {
    const m = (window as any).__mock
    m.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'here is the status' })
    m.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: 'boom', retryable: false } })
  }, orc)

  await newSession(page, 'alpha', 'something else')
  await expect(page.getByTestId('evidence-panel')).toBeVisible()

  await page.keyboard.press('Meta+i')
  await expect(page.getByTestId('inbox')).toBeVisible()
  await page.getByTestId(`mail-waiting-${orc}`).click()
  await page.getByTestId('pane-open-session').click()

  await expect(page.getByTestId('evidence-panel')).toHaveCount(0)
  await expect(page.getByTestId('assistant-button')).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => (window as any).__store.getState().view)).toBe('assistant')
})

async function plantForeman(page: Page, memberId: string, name: string): Promise<string> {
  return page.evaluate(
    ({ memberId, name }) => {
      const m = (window as any).__mock
      const member = m.heldSessions.get(memberId)
      const id = 'coord-foreman-1'
      const session = {
        ...member,
        id,
        projectId: null,
        kind: 'coordinator',
        name,
        autoNamed: false,
        worktree: null,
        parentSessionId: null,
        scopeSessionIds: [memberId],
        roleAppend: 'You are the foreman of the task',
        appId: 'control',
      }
      m.heldSessions.set(id, session)
      m.emit({ type: 'session_created', sessionId: id, session })
      return id
    },
    { memberId, name },
  )
}

test('A foreman left by the removed control app has no sidebar row and opens from the palette', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'session that will become a member')
  const workerId = await page.evaluate(() => [...(window as any).__mock.heldSessions.keys()][0])

  const foremanId = await plantForeman(page, workerId, 'Implement the skill')
  await expect.poll(() => page.evaluate((id) => !!(window as any).__store.getState().sessions[id], foremanId)).toBe(true)

  await expect(page.getByTestId('sidebar')).not.toContainText('Implement the skill')
  await expect(page.getByTestId('sidebar')).not.toContainText('No mini app')

  await page.keyboard.press('Meta+k')
  await page.getByTestId('palette-input').fill('Implement the skill')
  await page.getByTestId('palette-item-session').click()
  await expect(page.getByTestId('session-view')).toBeVisible()
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId)).toBe(foremanId)
})

test('Opening a coordinator session shows an empty evidence panel — it does not fall back to the last project', async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await newSession(page, 'alpha', 'session that will become a member')
  const workerId = await page.evaluate(() => [...(window as any).__mock.heldSessions.keys()][0])

  await expect(page.getByTestId('evidence-panel')).toBeVisible()

  const coordinatorId = await plantForeman(page, workerId, 'Implement the skill')

  await page.evaluate((id: string) => (window as any).__store.getState().focusSession(id), coordinatorId)
  await expect(page.getByTestId('session-view')).toBeVisible()
  await expect(page.getByTestId('evidence-panel')).toHaveCount(0)
  await expect(page.getByTestId('evidence-rail-shell')).toHaveCount(0)

  await page.evaluate((id: string) => (window as any).__store.getState().focusSession(id), workerId)
  await expect(page.getByTestId('evidence-panel')).toBeVisible()
})

test('If the Assistant fails to come to life, the first question returns to the composer (#180)', async ({
  page,
}) => {
  await setup(page)
  await page.evaluate(() => {
    ;(window as any).__mock.assistant.get = async () => {
      throw new Error('no tool')
    }
  })
  await page.getByTestId('assistant-input').fill('what is running?')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('assistant-input')).toHaveValue('what is running?')
})

test("Turning on ⌘Enter to send also keeps the Assistant's first composer from sending on a plain Enter (#180)", async ({
  page,
}) => {
  await setup(page)
  await page.evaluate(() => {
    const st = (window as any).__store
    st.setState({ prefs: { ...st.getState().prefs, sendWithModifierEnter: true } })
  })
  await page.getByTestId('assistant-input').fill('not yet')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('assistant-input')).toHaveValue('not yet\n')
  await expect(page.getByTestId('assistant-empty')).toBeVisible()
  expect(await page.evaluate(() => (window as any).__store.getState().assistantId)).toBeNull()
})

test('When the Assistant session is deleted, its screen is the start screen again and a new question starts a new session', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await page.getByTestId('assistant-button').click()
  await page.getByTestId('assistant-input').fill('hello')
  await page.getByTestId('assistant-input').press('Enter')
  await expect(page.getByTestId('msg-user').first()).toBeVisible()
  const first = await page.evaluate(() => (window as any).__store.getState().assistantId as string)

  await page.evaluate((id) => {
    const mock = (window as any).__mock
    mock.heldSessions.delete(id)
    mock.emit({ type: 'session_deleted', sessionId: id })
  }, first)

  await expect(page.getByTestId('assistant-empty')).toBeVisible()
  await page.getByTestId('assistant-input').fill('again')
  await page.getByTestId('assistant-input').press('Enter')
  await expect.poll(() => page.evaluate(() => (window as any).__store.getState().assistantId as string)).not.toBe(first)
})
