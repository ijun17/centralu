import { test, expect, type Page } from '@playwright/test'
import { setup } from './fixtures/control.js'
import { startSession, trustProjects } from './fixtures/new-session.js'

const PAST = (tool: string, externalId: string, title: string) => ({
  externalId,
  tool,
  title,
  updatedAt: Date.now() - 3600_000,
  createdAt: null,
  branch: 'main',
  imported: false,
  importedAs: null,
})

async function seed(page: Page, sessions: Record<string, unknown>[], history: Record<string, { role: string; text: string }[]> = {}) {
  await page.evaluate(
    ({ sessions, history }) => {
      const m = (window as any).__mock
      m.externalSessions = { supported: true, sessions }
      for (const [id, msgs] of Object.entries(history)) m.externalHistory.set(id, msgs)
    },
    { sessions, history },
  )
}

async function recordToasts(page: Page) {
  await page.evaluate(() => {
    const w = window as any
    w.__toasts = []
    w.__store.setState({ toast: null })
    w.__store.subscribe((s: { toast: string | null }, prev: { toast: string | null }) => {
      if (s.toast && s.toast !== prev.toast) w.__toasts.push(s.toast)
    })
  })
}
const toasts = (page: Page) => page.evaluate(() => (window as any).__toasts as string[])

const focused = (page: Page) => page.evaluate(() => (window as any).__store.getState().focusedSessionId as string | null)
const stored = (page: Page, id: string) => page.evaluate((s) => (window as any).__store.getState().sessions[s] ?? null, id)
const inMock = (page: Page, id: string) => page.evaluate((s) => (window as any).__mock.heldSessions.has(s) as boolean, id)

async function plus(page: Page): Promise<string> {
  const id = await startSession(page, 'alpha')
  await expect(page.getByTestId('session-start')).toBeVisible()
  return id
}

test("a linked machine's session offers the tool picker only once its conversation is read and found empty", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await page.evaluate(async () => {
    const w = window as any
    const project = Object.values(w.__store.getState().projects)[0] as { id: string; path: string }
    const info = await w.__mock.agents.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' })
    const read = w.__mock.messages.load.bind(w.__mock.messages)
    w.__mock.messages.load = (...a: unknown[]) => new Promise((done) => (w.__readHistory = () => done(read(...a))))
    w.__store.setState((s: any) => ({ sessions: { ...s.sessions, [info.id]: { ...s.sessions[info.id], machine: 'studio' } } }))
    return info.id as string
  })
  await page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)
  await expect(page.getByTestId('session-view')).toBeVisible()
  await expect.poll(() => page.evaluate(() => typeof (window as any).__readHistory)).toBe('function')
  await expect(page.getByTestId('session-start')).toHaveCount(0)
  await page.evaluate(() => (window as any).__readHistory())
  await expect(page.getByTestId('session-start')).toBeVisible()
})

test("the empty screen lists the project's past conversations, and picking one resumes it in place of the empty session", async ({
  page,
}) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seed(page, [PAST('claude', 'ext-1', "yesterday's refactor"), PAST('codex', 'ext-x', 'a codex thread')], {
    'ext-1': [
      { role: 'user', text: 'split this module up' },
      { role: 'assistant', text: 'Split into three files' },
    ],
  })
  await recordToasts(page)
  const empty = await plus(page)
  const list = page.getByTestId('past-conversations')
  await expect(list.getByTestId('past-conversation-ext-1')).toContainText("yesterday's refactor")
  await expect(list.getByTestId('past-conversation-ext-x')).toHaveCount(0)

  await list.getByTestId('past-conversation-ext-1').click()
  await expect.poll(() => focused(page)).not.toBe(empty)
  const resumed = (await focused(page))!
  expect(await page.evaluate(() => (window as any).__mock.lastCreateParams)).toMatchObject({
    tool: 'claude',
    resumeExternalId: 'ext-1',
    importHistory: true,
  })
  await expect(page.getByTestId('msg-user')).toContainText('split this module up')
  await expect.poll(() => inMock(page, empty)).toBe(false)
  await expect.poll(() => stored(page, empty)).toBeNull()
  expect(await stored(page, resumed)).not.toBeNull()
  expect(await toasts(page)).toEqual([])
  await expect(page.getByTestId('session-start')).toHaveCount(0)
})

test('a past conversation already open is a jump to its session, and the empty one goes', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seed(page, [PAST('claude', 'ext-1', "yesterday's work")], { 'ext-1': [{ role: 'user', text: "yesterday's work" }] })
  await plus(page)
  await page.getByTestId('past-conversation-ext-1').click()
  await expect(page.getByTestId('msg-user')).toContainText("yesterday's work")
  const open = (await focused(page))!
  const count = await page.evaluate(() => (window as any).__mock.heldSessions.size as number)

  await recordToasts(page)
  const empty = await plus(page)
  const row = page.getByTestId('past-conversation-ext-1')
  await expect(row).toContainText('Already open')
  await row.click()
  await expect.poll(() => focused(page)).toBe(open)
  await expect.poll(() => inMock(page, empty)).toBe(false)
  expect(await page.evaluate(() => (window as any).__mock.heldSessions.size as number)).toBe(count)
  expect(await toasts(page)).toEqual([])
})

test('the tool buttons switch the same session, keep a typed draft, and read that tool\'s past conversations', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seed(page, [PAST('claude', 'ext-1', 'a claude thread'), PAST('codex', 'ext-x', 'a codex thread')])
  const id = await plus(page)
  const count = await page.evaluate(() => (window as any).__mock.heldSessions.size as number)
  await expect(page.getByTestId('session-start-tool-claude')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('past-conversation-ext-1')).toBeVisible()
  await page.getByTestId('prompt-input').fill('half a thought')

  await page.getByTestId('session-start-tool-codex').click()
  await expect(page.getByTestId('session-start-tool-codex')).toHaveAttribute('aria-checked', 'true')
  expect(await focused(page)).toBe(id)
  expect((await stored(page, id))?.tool).toBe('codex')
  expect(await page.evaluate(() => (window as any).__mock.heldSessions.size as number)).toBe(count)
  await expect(page.getByTestId('prompt-input')).toHaveValue('half a thought')
  await expect(page.getByTestId('past-conversation-ext-x')).toBeVisible()
  await expect(page.getByTestId('past-conversation-ext-1')).toHaveCount(0)
})

const codexAs = (page: Page, st: { installed: boolean; loggedIn: boolean }) =>
  page.evaluate((s) => {
    const m = (window as any).__mock
    m.detected = m.detected.map((t: { name: string }) => (t.name === 'codex' ? { ...t, ...s } : t))
  }, st)

for (const { status, why } of [
  { status: { installed: false, loggedIn: false }, why: 'not installed' },
  { status: { installed: true, loggedIn: false }, why: 'logged out' },
]) {
  test(`a tool that cannot run here is not offered, and the session's own stands alone: ${why}`, async ({ page }) => {
    await setup(page, { projects: ['/tmp/alpha'] })
    await codexAs(page, status)
    const id = await plus(page)
    await expect(page.getByTestId('session-start')).toBeVisible()
    await expect(page.getByTestId('session-start-tools').getByRole('radio')).toHaveCount(1)
    await expect(page.getByTestId('session-start-tool-claude')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByTestId('session-start-tool-codex')).toHaveCount(0)
    expect((await stored(page, id))?.tool).toBe('claude')
  })
}

test("the session's own tool stands even when it cannot run, beside the one that can", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await plus(page)
  await page.getByTestId('session-start-tool-codex').click()
  await expect.poll(async () => (await stored(page, id))?.tool).toBe('codex')
  await codexAs(page, { installed: false, loggedIn: false })
  await plus(page)
  await page.getByTestId(`session-row-${id}`).click()
  await expect(page.getByTestId('session-start')).toBeVisible()
  await expect(page.getByTestId('session-start-tool-codex')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('session-start-tool-claude')).toBeEnabled()
})

test('every tool is offered when the machine could not be asked', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await codexAs(page, { installed: false, loggedIn: false })
  await page.evaluate(() => {
    ;(window as any).__mock.agents.detect = async () => {
      throw new Error('the machine did not answer')
    }
  })
  await plus(page)
  await expect(page.getByTestId('session-start-tool-claude')).toBeVisible()
  await expect(page.getByTestId('session-start-tool-codex')).toBeEnabled()
})

test('the past conversations show their shape while they are read', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seed(page, [PAST('claude', 'ext-1', 'a claude thread'), PAST('codex', 'ext-x', 'a codex thread')])
  await page.evaluate(() => ((window as any).__mock.holdExternalSessions = true))
  await plus(page)
  await expect(page.getByTestId('past-conversations-loading')).toBeVisible()
  await expect(page.getByTestId('past-conversations')).toHaveCount(0)
  await page.evaluate(() => (window as any).__mock.releaseExternalSessions())
  await expect(page.getByTestId('past-conversation-ext-1')).toBeVisible()
  await expect(page.getByTestId('past-conversations-loading')).toHaveCount(0)
})

test("a pick shows the other tool's list read as the screen opened, and back again, with no wait", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await seed(page, [PAST('claude', 'ext-1', 'a claude thread'), PAST('codex', 'ext-x', 'a codex thread')])
  await plus(page)
  await expect(page.getByTestId('past-conversation-ext-1')).toBeVisible()
  await page.evaluate(() => ((window as any).__mock.holdExternalSessions = true))
  await page.getByTestId('session-start-tool-codex').click()
  await expect(page.getByTestId('past-conversation-ext-x')).toBeVisible()
  await page.getByTestId('session-start-tool-claude').click()
  await expect(page.getByTestId('past-conversation-ext-1')).toBeVisible()
  await expect(page.getByTestId('past-conversations-loading')).toHaveCount(0)
  await page.evaluate(() => (window as any).__mock.releaseExternalSessions())
})

test('a pick shows the tool at once, with its own name, before the host answers', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await plus(page)
  await page.evaluate(() => {
    const w = window as any
    w.__mock.agents.switchTool = () => new Promise(() => {})
  })
  await page.getByTestId('session-start-tool-codex').click()
  await expect(page.getByTestId('session-start-tool-codex')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('session-start-tool-codex')).toHaveText('Codex')
  expect((await stored(page, id))?.tool).toBe('codex')
})

test('a pick the host refuses goes back to the last tool and says why', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await plus(page)
  await recordToasts(page)
  await page.evaluate(() => {
    const w = window as any
    w.__mock.agents.switchTool = async () => {
      throw new Error('Codex is not signed in')
    }
  })
  await page.getByTestId('session-start-tool-codex').click()
  await expect.poll(() => toasts(page)).toEqual(['Could not switch the agent: Codex is not signed in'])
  await expect(page.getByTestId('session-start-tool-claude')).toHaveAttribute('aria-checked', 'true')
  expect((await stored(page, id))?.tool).toBe('claude')
})

test('an earlier pick answered after a later one does not flip the screen back', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await plus(page)
  await page.evaluate(() => {
    const w = window as any
    const real = w.__mock.agents.switchTool
    w.__answers = []
    w.__mock.agents.switchTool = ({ sessionId, tool }: { sessionId: string; tool: string }) =>
      new Promise((resolve) => w.__answers.push(() => resolve(real({ sessionId, tool }))))
  })
  await page.getByTestId('session-start-tool-codex').click()
  await page.getByTestId('session-start-tool-claude').click()
  await expect(page.getByTestId('session-start-tool-claude')).toHaveAttribute('aria-checked', 'true')
  await page.evaluate(() => (window as any).__answers[0]())
  await page.evaluate(() => new Promise((r) => setTimeout(r, 50)))
  await expect(page.getByTestId('session-start-tool-claude')).toHaveAttribute('aria-checked', 'true')
  expect((await stored(page, id))?.tool).toBe('claude')
  await page.evaluate(() => (window as any).__answers[1]())
  await expect.poll(async () => (await stored(page, id))?.tool).toBe('claude')
})

test("New session stands a pending row until the session's own row takes its place", async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await trustProjects(page, ['alpha'])
  await page.evaluate(() => {
    const w = window as any
    const real = w.__mock.agents.createSession
    w.__mock.agents.createSession = (params: unknown) => new Promise((go) => (w.__create = () => go(real(params))))
  })
  await page.getByTestId('project-menu-alpha').click()
  await page.getByTestId('new-session-alpha').click()
  const pending = page.locator('[data-testid^="pending-session-"]')
  await expect(pending).toBeVisible()
  await expect(pending).toContainText('New session')
  await page.waitForFunction(() => typeof (window as any).__create === 'function')
  await page.evaluate(() => (window as any).__create())
  await expect(page.getByTestId('session-start')).toBeVisible()
  await expect(pending).toHaveCount(0)
})

test('a New session the host refuses takes the pending row away and says why', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await trustProjects(page, ['alpha'])
  await recordToasts(page)
  await page.evaluate(() => {
    const w = window as any
    w.__mock.agents.createSession = () =>
      new Promise((_, no) => (w.__refuse = () => no(new Error('no room'))))
  })
  await page.getByTestId('project-menu-alpha').click()
  await page.getByTestId('new-session-alpha').click()
  await expect(page.locator('[data-testid^="pending-session-"]')).toBeVisible()
  await page.waitForFunction(() => typeof (window as any).__refuse === 'function')
  await page.evaluate(() => (window as any).__refuse())
  await expect(page.locator('[data-testid^="pending-session-"]')).toHaveCount(0)
  await expect.poll(() => toasts(page)).toEqual(['Could not start a session: no room'])
})
