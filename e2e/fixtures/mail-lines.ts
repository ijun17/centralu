import type { Page } from '@playwright/test'
import { newSession, setup } from './control.js'

export const PERSON = { address: 'person', kind: 'person', sessionId: null, name: null, state: null }
export const party = (sid: string, name: string) => ({ address: `session:mock/${sid}`, kind: 'session', sessionId: sid, name, state: 'idle' })

export const seed = (page: Page, spec: Record<string, unknown>) => page.evaluate((s) => (window as any).__mock.seedMail(s) as string, spec)

export const mailLine = (page: Page, sessionId: string, ids: string[], sent = false) =>
  page.evaluate(
    ([s, m, out]) =>
      (window as any).__mock.emit({ type: 'notice', sessionId: s, level: 'info', from: 'Centralu', label: 'mail', text: out ? 'Sent a mail' : `${m.length} messages from a session of your project`, ...(out ? { sent: true } : {}), mail: m.map((messageId) => ({ messageId })) }),
    [sessionId, ids, sent] as const,
  )

export const rename = (page: Page, sessionId: string, name: string) => page.evaluate(([s, n]) => (window as any).__store.getState().rename(s, n), [sessionId, name] as const)

export const bubble = (page: Page, id: string) => page.locator(`[data-mail="${id}"]`)

export async function twoSessions(page: Page): Promise<{ other: string; sid: string }> {
  await setup(page, { projects: ['/tmp/alpha'] })
  const other = await newSession(page, 'alpha', 'other task')
  const sid = await newSession(page, 'alpha', 'this task')
  return { other, sid }
}

export const comeBack = (page: Page, sessionId: string, words: string) =>
  page.evaluate(([s, w]) => (window as any).__mock.emit({ type: 'notice', sessionId: s, level: 'warning', text: '1 message(s) were not delivered', undelivered: [w] }), [sessionId, words] as const)

export const answerTo = (page: Page, ask: string) => page.evaluate((id) => (window as any).__mock.mail.read({ id }).then((r: any) => r.chain.find((m: any) => m.replyTo === id) as { id: string; body: string; choice: { n: number } | null }), ask)
