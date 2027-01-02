import { expect, test, type Page } from '@playwright/test'
import { openMock } from './fixtures/mock-page.js'

type Mock = {
  emit(e: Record<string, unknown>, id?: string): void
  agents: { createSession(o: Record<string, unknown>): Promise<{ id: string }> }
  notifications: unknown[]
  alerts: unknown[]
}

const PARSER = { address: 'session:mock/s1', kind: 'session', sessionId: 's1', name: 'Parser', state: 'idle' }

async function openWindow(page: Page): Promise<void> {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()
  await page.evaluate(() => (window as any).__store.getState().setAppFocused(false))
}

const emit = (page: Page, e: Record<string, unknown>, id?: string) =>
  page.evaluate(({ ev, eid }) => ((window as any).__mock as Mock).emit(ev, eid), { ev: e, eid: id })
const raised = (page: Page) => page.evaluate(() => ({ notifications: ((window as any).__mock as Mock).notifications.length, alerts: ((window as any).__mock as Mock).alerts.length }))

const mail = (messageId: string) => ({ type: 'mail_changed', toPerson: true, arrived: { messageId, from: PARSER, needsReply: false, preview: 'Done.' } })

test('two windows raise one notification for one mail, and none for a change that is no new mail', async ({ page, context }) => {
  const other = await context.newPage()
  await openWindow(page)
  await openWindow(other)

  for (const w of [page, other]) await emit(w, mail('m1'))
  for (const w of [page, other]) await emit(w, { type: 'mail_changed', toPerson: false })
  await expect.poll(async () => ((await raised(page)).alerts + (await raised(other)).alerts)).toBe(1)

  for (const w of [other, page]) await emit(w, mail('m2'))
  await expect.poll(async () => ((await raised(page)).alerts + (await raised(other)).alerts)).toBe(2)
  const both = [await raised(page), await raised(other)]
  expect(both.reduce((n, r) => n + r.notifications, 0)).toBe(2)
})

test('two windows raise one notification for a program’s request (#3650)', async ({ page, context }) => {
  const other = await context.newPage()
  await openWindow(page)
  await openWindow(other)
  const request = { requestId: 'hr-shared', method: 'trash.purge', question: 'Delete it?', client: null, session: null, createdAt: Date.now(), expiresAt: Date.now() + 60_000 }
  for (const w of [page, other]) await emit(w, { type: 'host_request', request })
  for (const w of [page, other]) await expect(w.getByTestId('host-request-card')).toBeVisible()
  const alerts = async () => (await raised(page)).alerts + (await raised(other)).alerts
  await expect.poll(alerts).toBe(1)
  for (const w of [page, other]) await emit(w, mail('m1'))
  await expect.poll(alerts).toBe(2)
  for (const w of [page, other]) await w.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  expect(await alerts()).toBe(2)
})

test('two windows raise one notification for an approval and one for an error, though they count the session apart', async ({ page, context }) => {
  const other = await context.newPage()
  await openWindow(page)
  await openWindow(other)
  const info = await page.evaluate(() => ((window as any).__mock as Mock).agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude' }))
  const sid = info.id
  for (const w of [page, other]) await emit(w, { type: 'session_created', sessionId: sid, session: info })
  await page.evaluate((id) => {
    const store = (window as any).__store
    store.setState((s: any) => ({ sessions: { ...s.sessions, [id]: { ...s.sessions[id], lastSeq: 40 } } }))
  }, sid)
  const both = async (e: Record<string, unknown>, id: string) => {
    for (const w of [page, other]) await emit(w, { sessionId: sid, ...e }, id)
  }
  const alerts = async () => (await raised(page)).alerts + (await raised(other)).alerts

  await both({ type: 'state_change', state: 'working' }, 'e1:2')
  await both({ type: 'approval_request', seq: 5, requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/tmp/p1' } }, 'e1:3')
  await expect.poll(alerts).toBe(1)

  await both({ type: 'approval_resolved', seq: 6, requestId: 'r1', decision: 'allow' }, 'e1:4')
  await both({ type: 'error', seq: 7, error: { code: 'internal', message: 'boom', retryable: false } }, 'e1:5')
  await expect.poll(alerts).toBe(2)
  await page.waitForTimeout(600)
  expect(await alerts()).toBe(2)
})
