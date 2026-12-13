import type { Page } from '@playwright/test'
import { newSession as sharedNewSession, setup as sharedSetup } from './control.js'

export const setup = (page: Page, path = '/tmp/alpha') => sharedSetup(page, { projects: [path] })

export const newSession = (page: Page, project: string, tool: 'claude' | 'codex', prompt: string): Promise<string> =>
  sharedNewSession(page, project, prompt, { tool })

export async function openGrid(page: Page, ids: string[]) {
  await page.evaluate(
    (l: string[]) => (window as never as { __store: any }).__store.getState().setGridPanels(l.map((sessionId: string) => ({ kind: 'session', sessionId }))),
    ids,
  )
  await page.getByTestId('grid-button').click()
}
