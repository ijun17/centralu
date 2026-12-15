import { test, expect, type Locator, type Page } from '@playwright/test'
import { assistantWithChildren } from './sidebar-fold.js'

const TILE_GAP = 6
const PROJECTS_GAP = 20

const box = async (loc: Locator) => (await loc.boundingBox())!
const bottom = (b: { y: number; height: number }) => b.y + b.height

async function gaps(page: Page) {
  const search = await box(page.getByTestId('search-button'))
  const assistant = await box(page.getByTestId('assistant-button'))
  const grid = await box(page.getByTestId('grid-button'))
  const report = await box(page.getByTestId('report-button'))
  const projects = await box(page.getByTestId('sidebar-projects-head'))
  return {
    fromSearch: assistant.y - bottom(search),
    assistantToGrid: grid.y - bottom(assistant),
    gridToReport: report.y - bottom(grid),
    reportToProjects: projects.y - bottom(report),
  }
}

export function sidebarTileTests() {
  test('Sidebar tiles: Assistant, Grid and Report sit one gap apart', async ({ page }) => {
    await assistantWithChildren(page)
    await expect(page.getByTestId('assistant-children')).toHaveCount(0)
    const g = await gaps(page)
    expect(g.assistantToGrid).toBe(TILE_GAP)
    expect(g.gridToReport).toBe(g.assistantToGrid)
    expect(g.fromSearch).toBe(TILE_GAP)
    expect(g.reportToProjects).toBe(PROJECTS_GAP)
  })

  test('Sidebar tiles: the Assistant children sit under its tile and the gap to Grid stays the same', async ({ page }) => {
    await assistantWithChildren(page)
    await page.getByTestId('assistant-button').click()
    const list = page.getByTestId('assistant-children')
    await expect(list).toBeVisible()
    await expect
      .poll(async () => (await box(page.getByTestId('grid-button'))).y - bottom(await box(list)))
      .toBe(TILE_GAP)
    const button = await box(page.getByTestId('assistant-button'))
    expect((await box(list)).y - bottom(button)).toBe(2)
    const grid = await box(page.getByTestId('grid-button'))
    const report = await box(page.getByTestId('report-button'))
    expect(report.y - bottom(grid)).toBe(TILE_GAP)
  })
}
