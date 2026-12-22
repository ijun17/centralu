import { expect, type Page } from '@playwright/test'

const sessionIds = (page: Page) =>
  page.evaluate(() => Object.keys((window as any).__store.getState().sessions) as string[])

export async function trustProjects(page: Page, names?: string[]): Promise<void> {
  await page.evaluate(async (only) => {
    type Project = { id: string; name: string; trusted: boolean }
    const st: { projects: Record<string, Project>; setProjectTrusted(id: string, trusted: boolean): Promise<void> } = (window as any).__store.getState()
    for (const p of Object.values(st.projects)) {
      if (!p.trusted && (!only || only.includes(p.name))) await st.setProjectTrusted(p.id, true)
    }
  }, names ?? null)
}

export async function sidebarOpen(page: Page): Promise<void> {
  const sidebar = page.getByTestId('sidebar')
  if ((await sidebar.getAttribute('data-shown')) === 'false') await page.getByTestId('sidebar-toggle').click()
  await expect(sidebar).toHaveAttribute('data-shown', 'true')
}

export async function startSession(page: Page, projectName: string): Promise<string> {
  await trustProjects(page, [projectName])
  await sidebarOpen(page)
  const before = new Set(await sessionIds(page))
  await page.getByTestId(`project-menu-${projectName}`).click()
  await page.getByTestId(`new-session-${projectName}`).click()
  let made = ''
  await expect
    .poll(async () => {
      made = (await sessionIds(page)).find((id) => !before.has(id)) ?? ''
      return made
    })
    .not.toBe('')
  await expect
    .poll(() => page.evaluate(() => (window as any).__store.getState().focusedSessionId as string | null))
    .toBe(made)
  return made
}

export async function openSessionDialog(page: Page, projectName: string): Promise<void> {
  await page.evaluate((name) => {
    const st = (window as any).__store.getState()
    const project = (Object.values(st.projects) as { id: string; name: string }[]).find((p) => p.name === name)
    if (!project) throw new Error(`no project named ${name}`)
    st.openNewSession(project.id)
  }, projectName)
  await expect(page.getByTestId('new-session-dialog')).toBeVisible()
}
