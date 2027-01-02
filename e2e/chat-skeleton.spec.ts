import { test, expect, type Page } from '@playwright/test'
import { setup } from './fixtures/control.js'
import { startSession } from './fixtures/new-session.js'

async function storedSession(page: Page, stored = true): Promise<string> {
  return page.evaluate((stored) => {
    const w = window as any
    const m = w.__mock
    const project = Object.values(w.__store.getState().projects)[0] as { id: string; path: string }
    return m.agents.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' }).then((info: any) => {
      const row = (seq: number, role: string, text: string) => ({ sessionId: info.id, seq, role, kind: 'text', payload: { text }, ts: Date.now() })
      const read = m.messages.load
      m.messages.load = (page: { sessionId: string }) =>
        page.sessionId === info.id ? new Promise((done) => (w.__releaseHistory = () => done(read(page)))) : read(page)
      if (stored) {
        m.heldMessages.set(info.id, [row(1, 'user', 'What changed?'), row(2, 'assistant', 'Two files.')])
        m.heldSessions.get(info.id).lastSeq = 2
        w.__store.setState((s: any) => ({ sessions: { ...s.sessions, [info.id]: { ...s.sessions[info.id], lastSeq: 2 } } }))
      }
      return info.id as string
    })
  }, stored)
}

const focus = (page: Page, id: string) => page.evaluate((sid) => (window as any).__store.getState().focusSession(sid), id)

test('a conversation not read yet shows its shape until the history arrives', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await storedSession(page)
  await focus(page, id)
  await expect(page.getByTestId('chat-skeleton')).toBeVisible()
  await expect(page.getByTestId('msg-user')).toHaveCount(0)

  await page.evaluate(() => (window as any).__releaseHistory())
  await expect(page.getByTestId('msg-user')).toContainText('What changed?')
  await expect(page.getByTestId('chat-skeleton')).toHaveCount(0)
})

test('a brand-new session has nothing to read and shows no skeleton', async ({ page }) => {
  await setup(page, { projects: ['/tmp/alpha'] })
  await startSession(page, 'alpha')
  await expect(page.getByTestId('session-start')).toBeVisible()
  await expect(page.getByTestId('chat-skeleton')).toHaveCount(0)

  const id = await storedSession(page, false)
  await focus(page, id)
  await expect(page.getByTestId('session-start')).toBeVisible()
  await expect(page.getByTestId('chat-skeleton')).toHaveCount(0)
})

test('a read that never answers is given up on after 10s, leaving the empty pane', async ({ page }) => {
  await page.clock.install()
  await setup(page, { projects: ['/tmp/alpha'] })
  const id = await storedSession(page)
  await page.clock.pauseAt(new Date(Date.now() + 60_000))
  await focus(page, id)
  await expect(page.getByTestId('chat-skeleton')).toBeVisible()
  await page.clock.runFor(9_000)
  await expect(page.getByTestId('chat-skeleton')).toBeVisible()
  await page.clock.runFor(1_500)
  await expect(page.getByTestId('chat-skeleton')).toHaveCount(0)
  await expect(page.getByTestId('msg-user')).toHaveCount(0)
})
