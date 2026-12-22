import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'
import { tokenColor } from './tokens.js'

const HOOK =
  'UserPromptSubmit operation blocked by hook:\n[node /tmp/cc304/block-hook.mjs]: Prompts containing BLOCKME are not allowed here.\n\nOriginal prompt: BLOCKME reply with ok'
const CONFIG =
  'Codex is ignoring 2 unrecognized configuration settings. Check for typos or deprecated settings.\n' +
  '  user (/Users/someone/.codex/config.toml): `mcp_servers.plane.type` is ignored.\n' +
  '  user (/Users/someone/.codex/config.toml): `mcp_servers.playwright.type` is ignored.'

const CONFIG_READABLE = {
  type: 'notice',
  level: 'warning',
  text: CONFIG,
  oncePerSession: true,
  from: 'Codex',
  label: 'config warning',
  audience: 'you',
  summary: 'Codex ignored 2 settings in `~/.codex/config.toml`',
  items: ['mcp_servers.plane.type', 'mcp_servers.playwright.type'],
  hint: 'Codex already runs without them; removing them from the file only silences this notice.',
}

const HYDRATION = {
  type: 'notice',
  level: 'warning',
  text: 'Full-history hydration is deprecated for paginated threads; use `excludeTurns: true`, then page with `thread/turns/list` and `thread/items/list`.',
  oncePerSession: true,
  from: 'Codex',
  label: 'deprecation',
  audience: 'centralu',
  summary: 'Codex says Centralu loads thread history in an outdated way',
  hint: 'Nothing to do on your side; Centralu will switch to the paginated API (#342).',
}

async function emit(page: Page, sessionId: string, event: Record<string, unknown>) {
  await page.evaluate(([sid, e]) => (window as any).__mock.emit({ ...(e as object), sessionId: sid }), [sessionId, event] as const)
}

async function expectNoToast(page: Page) {
  expect(await page.evaluate(() => (window as any).__store.getState().toast)).toBeNull()
  expect(await page.getByTestId('toast').count()).toBe(0)
}

async function reopen(page: Page, sessionId: string) {
  await page.evaluate((sid) => {
    const store = (window as any).__store
    store.setState({ chat: { ...store.getState().chat, [sid]: undefined } })
    return store.getState().loadHistory(sid)
  }, sessionId)
}

export function agentNoticesTests(): void {
  test.describe('what the agent tools tell the person (#304)', () => {
    test('/clear leaves a line and empties the context gauge; it is still there after reopening', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const id = await newSession(page, 'alpha')
      await emit(page, id, { type: 'context_update', used: 15967, window: 200000, exactness: 'exact' })
      await expect(page.getByTestId('context-gauge')).toContainText('8%')

      await emit(page, id, { type: 'conversation_reset', trigger: 'clear' })
      const marks = page.getByTestId('msg-mark')
      await expect(marks).toHaveText(['Conversation cleared — the agent remembers nothing above this line'])
      await expect(page.getByTestId('context-gauge')).toContainText('—')
      await emit(page, id, { type: 'context_update', used: 14093, window: 200000, exactness: 'exact' })
      await expect(page.getByTestId('context-gauge')).toContainText('7%')

      await reopen(page, id)
      await expect(marks).toHaveText(['Conversation cleared — the agent remembers nothing above this line'])
    })

    test("a hook's block reason and a configuration warning are one quiet line each, the repeated warning once", async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const id = await newSession(page, 'alpha')
      await emit(page, id, { type: 'notice', level: 'warning', text: HOOK })
      await emit(page, id, { type: 'notice', level: 'warning', text: CONFIG, oncePerSession: true })
      await emit(page, id, { type: 'notice', level: 'warning', text: CONFIG, oncePerSession: true })

      const marks = page.getByTestId('msg-mark')
      await expect(marks).toHaveCount(2)
      await expect(marks.nth(0)).toContainText('Prompts containing BLOCKME are not allowed here.')
      await expect(marks.nth(1)).toContainText('`mcp_servers.plane.type` is ignored.')
      await expectNoToast(page)
      const stream = page.getByTestId('chat-stream')
      expect(await stream.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)

      await reopen(page, id)
      await expect(marks).toHaveCount(2)
    })

    test("Codex's notices say who speaks, what kind, and whose they are, start folded, and Codex's words open on demand (#342)", async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const id = await newSession(page, 'alpha')
      await emit(page, id, CONFIG_READABLE)
      await emit(page, id, CONFIG_READABLE)
      await emit(page, id, HYDRATION)
      await emit(page, id, { type: 'notice', level: 'warning', text: 'Exceeded skills context budget.', from: 'Codex', label: 'warning' })

      const marks = page.getByTestId('msg-mark')
      await expect(marks).toHaveCount(3)
      const [config, hydration, unknown] = [marks.nth(0), marks.nth(1), marks.nth(2)]

      await expect(config.getByTestId('notice-head')).toHaveText('Codex · config warning')
      await expect(config.getByTestId('notice-audience')).toHaveText('for you')
      await expect(config.getByTestId('mark-toggle')).toHaveAttribute('aria-expanded', 'false')
      await expect(config.getByTestId('notice-summary')).toHaveCount(0)
      await config.getByTestId('mark-toggle').click()
      await expect(config.getByTestId('notice-summary')).toHaveText('Codex ignored 2 settings in ~/.codex/config.toml')
      const items = config.getByTestId('notice-items').locator('li')
      await expect(items).toHaveText(['mcp_servers.plane.type', 'mcp_servers.playwright.type'])
      const [first, second] = await items.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top))
      expect(second!).toBeGreaterThan(first!)
      await expect(config.getByTestId('notice-hint')).toHaveText(
        'Codex already runs without them; removing them from the file only silences this notice.',
      )
      await expect(config.getByTestId('notice-original')).toHaveCount(0)
      await config.getByTestId('notice-original-toggle').click()
      await expect(config.getByTestId('notice-original-toggle')).toHaveAttribute('aria-expanded', 'true')
      await expect(config.getByTestId('notice-original')).toContainText('`mcp_servers.plane.type` is ignored.')
      await config.getByTestId('notice-original-toggle').click()
      await expect(config.getByTestId('notice-original')).toHaveCount(0)

      await expect(hydration.getByTestId('notice-head')).toHaveText('Codex · deprecation')
      await expect(hydration.getByTestId('notice-audience')).toHaveText('for Centralu')
      const hydrationToggle = hydration.getByTestId('mark-toggle')
      await expect(hydrationToggle).toHaveAttribute('aria-expanded', 'false')
      await expect(hydration.getByTestId('notice-summary')).toHaveCount(0)
      await hydrationToggle.press('Enter')
      await expect(hydrationToggle).toHaveAttribute('aria-expanded', 'true')
      await expect(hydration.getByTestId('notice-summary')).toHaveText('Codex says Centralu loads thread history in an outdated way')
      await expect(hydration.getByTestId('notice-hint')).toHaveText('Nothing to do on your side; Centralu will switch to the paginated API (#342).')
      await expect(hydration).not.toContainText('excludeTurns')

      await expect(unknown.getByTestId('notice-head')).toHaveText('Codex · warning')
      await unknown.getByTestId('mark-toggle').click()
      await expect(unknown.getByTestId('notice-summary')).toHaveText('Exceeded skills context budget.')
      await expect(unknown.getByTestId('notice-original-toggle')).toHaveCount(0)

      await expectNoToast(page)
      const stream = page.getByTestId('chat-stream')
      expect(await stream.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)

      const audienceColors = async () => ({
        you: await config.getByTestId('notice-audience').evaluate((el) => getComputedStyle(el).color),
        centralu: await hydration.getByTestId('notice-audience').evaluate((el) => getComputedStyle(el).color),
        muted: await tokenColor(page, '--color-ink-muted'),
        faint: await tokenColor(page, '--color-ink-faint'),
      })
      const dark = await audienceColors()
      expect(dark.you).toBe(dark.muted)
      expect(dark.centralu).toBe(dark.faint)
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-appearance').click()
      await page.getByTestId('settings-theme-pick').selectOption('light')
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light')
      await page.keyboard.press('Escape')
      const light = await audienceColors()
      expect(light.you).toBe(light.muted)
      expect(light.centralu).toBe(light.faint)
      expect(light.you).not.toBe(dark.you)

      await reopen(page, id)
      await expect(marks).toHaveCount(3)
      await expect(marks.nth(0).getByTestId('notice-head')).toHaveText('Codex · config warning')
      await marks.nth(0).getByTestId('mark-toggle').click()
      await expect(marks.nth(0).getByTestId('notice-summary')).toHaveText('Codex ignored 2 settings in ~/.codex/config.toml')
      await expect(marks.nth(1).getByTestId('notice-audience')).toHaveText('for Centralu')
    })

    test('a model switch the tool made changes the model shown, without a toast; its notice says why', async ({ page }) => {
      await setup(page, ['/tmp/alpha'])
      const id = await newSession(page, 'alpha')
      await emit(page, id, {
        type: 'notice',
        level: 'warning',
        text: 'claude-opus-4-8 declined to answer, so Claude Code switched this session to claude-sonnet-4-6',
      })
      await emit(page, id, { type: 'settings_changed', model: 'claude-sonnet-4-6', effort: null, verbosity: null, serviceTier: null, by: 'tool' })
      await expectNoToast(page)

      await expect(page.getByTestId('settings-open')).toContainText('claude-sonnet-4-6')
      await expect(page.getByTestId('msg-mark')).toContainText(['switched this session to claude-sonnet-4-6'])
    })
  })
}
