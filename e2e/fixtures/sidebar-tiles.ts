import { test, expect, type Locator, type Page } from '@playwright/test'
import { setup } from './control.js'

const SEARCH_GAP = 8
const ROW_GAP = 0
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
  test('Sidebar menu: Assistant, Grid and Report follow each other with no gap, under the search field', async ({ page }) => {
    await setup(page, { projects: ['/tmp/consumer'] })
    const g = await gaps(page)
    expect(g.assistantToGrid).toBe(ROW_GAP)
    expect(g.gridToReport).toBe(g.assistantToGrid)
    expect(g.fromSearch).toBe(SEARCH_GAP)
    expect(g.reportToProjects).toBe(PROJECTS_GAP)
  })
}
