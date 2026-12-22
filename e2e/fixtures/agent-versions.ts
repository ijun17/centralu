import { expect, test, type Page } from '@playwright/test'
import { newSession, setup } from './project-screen.js'
import { screenshots } from './screenshots.js'

async function emit(page: Page, sessionId: string, event: Record<string, unknown>) {
  await page.evaluate(([sid, e]) => (window as any).__mock.emit({ ...(e as object), sessionId: sid }), [sessionId, event] as const)
}

async function installed(page: Page, versions: Record<string, string | null>) {
  await page.evaluate((v) => (window as any).__mock.setInstalledVersions(v), versions)
}

async function start(page: Page): Promise<string> {
  await setup(page, ['/tmp/alpha'])
  const id = await newSession(page, 'alpha')
  await emit(page, id, { type: 'agent_version', version: '2.1.282' })
  return id
}

export function agentVersionsTests(): void {
  test.describe('agent CLI versions (#297)', () => {
    test('the header says quietly when the installed CLI is newer than the one the session runs, and nothing otherwise', async ({ page }) => {
      const id = await start(page)
      const notice = page.getByTestId('agent-version-notice')
      await installed(page, { claude: '2.1.282' })
      await expect(notice).toHaveCount(0)

      await installed(page, { claude: '2.1.290' })
      await expect(page.getByTestId('agent-version-text')).toHaveText('Claude Code 2.1.290 installed — this session runs 2.1.282')
      const header = await page.getByTestId('session-name').boundingBox()
      const text = await page.getByTestId('agent-version-text').boundingBox()
      expect(Math.abs(text!.y + text!.height / 2 - (header!.y + header!.height / 2))).toBeLessThan(4)
      await expect(page.getByTestId('restart-session')).toBeVisible()

      await page.evaluate((sid) => (window as any).__store.setState((s: any) => ({ sessions: { ...s.sessions, [sid]: { ...s.sessions[sid], agentVersion: null } } })), id)
      await expect(notice).toHaveCount(0)
    })

    test('"Update idle sessions" restarts the idle one on the installed CLI, says so in the conversation, and leaves a busy one', async ({ page }) => {
      const id = await start(page)
      await installed(page, { claude: '2.1.290' })
      await expect(page.getByTestId('agent-version-notice')).toBeVisible()

      await emit(page, id, { type: 'state_change', state: 'working' })
      await emit(page, id, { type: 'message_delta', role: 'assistant', text: 'Working on it' })
      await page.getByTestId('agent-version-apply').click()
      await expect(page.getByTestId('toast')).toContainText('Nothing restarted: 1 session busy keeps its version for now')
      await expect(page.getByTestId('agent-version-notice')).toBeVisible()

      await emit(page, id, { type: 'turn_complete' })
      await page.getByTestId('agent-version-apply').click()
      await expect(page.getByTestId('toast')).toContainText('Restarted 1 session on the installed version')
      await expect(page.getByTestId('agent-version-notice')).toHaveCount(0)
      await page.getByTestId('msg-mark').last().getByTestId('mark-toggle').click()
      await expect(page.getByTestId('msg-mark').last()).toContainText('Claude Code restarted on 2.1.290 (was 2.1.282). The conversation continues.')
    })

    test('the model menu lists what the new CLI offers once the session runs it, without reopening the session', async ({ page }) => {
      const id = await start(page)
      await expect(page.getByTestId('settings-open')).toBeVisible()
      await page.evaluate(() => {
        const agents = (window as any).__mock.agents
        const models = agents.models.bind(agents)
        agents.models = async (...a: unknown[]) => {
          const read = await models(...a)
          return { ...read, models: [...read.models, { id: 'newer', label: 'Newer', efforts: [], defaultEffort: null, tiers: [] }] }
        }
      })
      await emit(page, id, { type: 'agent_version', version: '2.1.290' })
      await page.getByTestId('settings-open').click()
      await expect(page.getByTestId('settings-model-newer')).toBeVisible()
    })

    test('Settings says why a CLI was not updated, under the installed versions, until it is', async ({ page }) => {
      await start(page)
      await installed(page, { claude: '2.1.290', codex: '0.177.0' })
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-background').click()
      const group = page.getByTestId('settings-agent-versions')
      await expect(group).toContainText('Update agent CLIs automatically')
      await expect(group).not.toContainText('was not updated')
      const why = async (notUpdated: Record<string, string>) =>
        page.evaluate((n) => {
          const mock = (window as any).__mock
          mock.agentVersions = { ...mock.agentVersions, notUpdated: n }
          mock.emit({ type: 'agent_versions', status: mock.agentVersions })
        }, notUpdated)
      await why({ codex: "Failed to install EACCES: permission denied, open '/usr/local/lib/node_modules/@openai/codex/package.json'" })
      await expect(page.getByTestId('agent-versions-not-updated-codex')).toHaveText(/^Codex was not updated: Failed to install EACCES/)
      await group.scrollIntoViewIfNeeded()
      await screenshots(page, 'agent-cli-updates')
      await why({})
      await expect(group).not.toContainText('was not updated')
    })

    test('Settings lists the installed CLIs, and updating them by itself is on by default and can be turned off', async ({ page }) => {
      await start(page)
      await installed(page, { claude: '2.1.290', codex: null })
      await page.getByTestId('open-settings').click()
      await page.getByTestId('settings-tab-background').click()
      await expect(page.getByTestId('agent-versions-installed')).toHaveText('Installed: Claude Code 2.1.290')
      const box = page.getByTestId('agent-versions-auto-apply')
      await expect(box).toBeChecked()

      await box.uncheck()
      await expect(box).not.toBeChecked()
      expect(await page.evaluate(() => (window as any).__mock.agentVersions.autoApply)).toBe(false)
      await box.check()
      expect(await page.evaluate(() => (window as any).__mock.agentVersions.autoApply)).toBe(true)
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('agent-version-text')).toHaveAttribute('title', /restarts on 2\.1\.290 by itself once it is idle/)
    })
  })
}
