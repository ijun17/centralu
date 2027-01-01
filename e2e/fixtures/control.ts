import { expect, type Locator, type Page } from '@playwright/test'
import { openSessionDialog, startSession, trustProjects } from './new-session.js'
import { openMock } from './mock-page.js'

export async function setup(page: Page, opts: { projects?: string[]; trusted?: boolean } = {}) {
  await openMock(page)
  await expect(page.getByTestId('intro')).toBeVisible()
  await page.evaluate(async (paths: string[]) => {
    const st: { completeIntro(tool: string): Promise<void>; addProject(path: string): Promise<unknown> } = (window as any).__store.getState()
    await st.completeIntro('claude')
    for (const path of paths) await st.addProject(path)
  }, opts.projects ?? [])
  await expect(page.getByTestId('assistant-suggestions')).toBeVisible()
  for (const path of opts.projects ?? []) await expect(page.getByTestId(`project-${path.split('/').pop()}`)).toBeVisible()
  if (opts.trusted !== false) await trustProjects(page)
}

export const projectIdOf = (page: Page, name: string): Promise<string> =>
  page.evaluate((n) => Object.values<{ id: string; name: string }>((window as any).__store.getState().projects).find((p) => p.name === n)?.id as string, name)

export async function newSession(
  page: Page,
  projectName: string,
  prompt?: string,
  opts: { tool?: 'claude' | 'codex' } = {},
): Promise<string> {
  if (opts.tool) {
    await trustProjects(page, [projectName])
    await openSessionDialog(page, projectName)
    await page.getByTestId(`tool-option-${opts.tool}`).click()
    await page.getByTestId('create-session-confirm').click()
    await expect(page.getByTestId('new-session-dialog')).toBeHidden()
  } else {
    await startSession(page, projectName)
  }
  if (prompt !== undefined) {
    await page.getByTestId('prompt-input').fill(prompt)
    await page.getByTestId('prompt-input').press('Enter')
  }
  return page.evaluate(() => (window as any).__store.getState().focusedSessionId as string)
}

export async function unstar(page: Page, id: string): Promise<void> {
  await page.getByTestId(`session-menu-${id}`).click()
  await expect(page.getByTestId(`star-session-${id}`)).toHaveText('Unstar')
  await page.getByTestId(`star-session-${id}`).click()
  await expect(page.getByTestId(`star-session-${id}`)).toHaveCount(0)
  await expect.poll(() => page.evaluate((sid) => (window as any).__mock.heldSessions.get(sid)?.starred, id)).toBe(false)
}

export async function pickSetting(page: Page, testId: string, scope?: Locator) {
  const root = scope ?? page
  if (!(await page.getByTestId('settings-menu').isVisible())) {
    await root.getByTestId('settings-open').click()
  }
  await expect(page.getByTestId('settings-menu')).toBeVisible()
  await page.getByTestId('settings-menu').getByTestId(testId).click()
}

export async function injectApproval(page: Page, sessionIdx: number, detail: Record<string, unknown>) {
  return page.evaluate(
    ({ idx, d }) => {
      const m = (window as any).__mock
      const sessions = [...(m as any).heldSessions.values()]
      const s = sessions[idx]
      return m.requestApproval(s.id, d)
    },
    { idx: sessionIdx, d: detail },
  )
}

export async function emitEvent(page: Page, sessionIdx: number, event: Record<string, unknown>) {
  await page.evaluate(
    ({ idx, e }) => {
      const m = (window as any).__mock
      const sessions = [...(m as any).heldSessions.values()]
      m.emit({ ...e, sessionId: sessions[idx].id })
    },
    { idx: sessionIdx, e: event },
  )
}

export const inboxRows = (page: Page): Locator => page.locator('[data-testid="inbox-list"] button[data-testid^="mail-waiting-"]')

export async function failTurn(page: Page, sessionId: string, message = 'the API key is not valid', said = 'on it') {
  await page.evaluate(
    ([id, m, t]) => {
      const mock = (window as any).__mock
      mock.emit({ type: 'state_change', sessionId: id, state: 'working' })
      mock.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: t })
      mock.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: m, retryable: false } })
    },
    [sessionId, message, said],
  )
}

export const dropFile = (page: Page, name: string, type = 'application/pdf') =>
  page.evaluateHandle(
    ({ n, t }: { n: string; t: string }) => {
      const data = new DataTransfer()
      data.items.add(new File(['content'], n, { type: t }))
      return data
    },
    { n: name, t: type },
  )

export const QUESTIONS = [
  {
    question: 'What should we have for lunch?',
    header: 'Lunch',
    options: [
      { label: 'Kimbap', description: 'Fast' },
      { label: 'Ramen', description: 'Warm' },
    ],
    multiSelect: false,
  },
  {
    question: 'What about something to drink?',
    header: 'Drink',
    options: [
      { label: 'Water', description: 'A safe choice' },
      { label: 'Coffee', description: 'Wakes you up' },
    ],
    multiSelect: false,
  },
]

export async function seedLongChat(page: Page, sessionId: string) {
  await page.evaluate((sid: string) => {
    const store = (window as any).__store
    const items = Array.from({ length: 80 }, (_, i) => ({
      kind: i % 2 ? 'assistant' : 'user',
      seq: 1000 + i,
      text: `line ${i} `.repeat(60),
    }))
    store.setState({ chat: { ...store.getState().chat, [sid]: items } })
  }, sessionId)

  const stream = page.getByTestId('chat-stream')
  await expect
    .poll(async () => {
      await stream.evaluate((el) => (el.scrollTop = el.scrollHeight))
      return distanceFromBottom(stream)
    })
    .toBeLessThanOrEqual(80)
}

export function distanceFromBottom(stream: Locator): Promise<number> {
  return stream.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
}

export function nextFrames(page: Page, n = 2): Promise<void> {
  return page.evaluate(async (count) => {
    for (let i = 0; i < count; i++) await new Promise((r) => requestAnimationFrame(r))
  }, n)
}

export async function rowsMeasured(page: Page, stream: Locator): Promise<void> {
  const at = () => stream.evaluate((el) => [el.scrollHeight, el.scrollTop])
  await expect
    .poll(async () => {
      const before = await at()
      await nextFrames(page, 10)
      return String(await at()) === String(before)
    })
    .toBe(true)
}

export async function watchAppearance(page: Page, testId: string): Promise<() => Promise<boolean>> {
  const key = `__appeared_${testId}`
  await page.evaluate(
    ({ id, k }) => {
      const w = window as any
      const there = () => document.querySelector(`[data-testid="${id}"]`) !== null
      w[`${k}_watch`]?.disconnect()
      w[k] = there()
      w[`${k}_watch`] = new MutationObserver(() => {
        if (there()) w[k] = true
      })
      w[`${k}_watch`].observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-testid'] })
    },
    { id: testId, k: key },
  )
  return async () => {
    await nextFrames(page)
    return page.evaluate((k) => (window as any)[k] as boolean, key)
  }
}
