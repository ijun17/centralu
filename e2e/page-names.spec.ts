import { expect, test } from '@playwright/test'
import { PAGE_NAMES } from '@cc/protocol/page-names'
import { neverDrawn, type Scene } from './fixtures/page-names/scene.js'
import { cardsScene } from './fixtures/page-names/cards.js'
import { conversationScene } from './fixtures/page-names/conversation.js'
import { gridScene } from './fixtures/page-names/grid.js'
import { inboxScene } from './fixtures/page-names/inbox.js'
import { miniAppsScene } from './fixtures/page-names/mini-apps.js'
import { paletteScene } from './fixtures/page-names/palette.js'
import { projectScene } from './fixtures/page-names/project.js'
import { reportsScene } from './fixtures/page-names/reports.js'
import { schedulesScene } from './fixtures/page-names/schedules.js'
import { screenScene } from './fixtures/page-names/screen.js'
import { settingsScene } from './fixtures/page-names/settings.js'
import { sidePanelScene } from './fixtures/page-names/side-panel.js'
import { sidebarScene } from './fixtures/page-names/sidebar.js'
import { usageScene } from './fixtures/page-names/usage.js'

const SCENES: Partial<Record<keyof typeof PAGE_NAMES, Scene>> = {
  sidebar: sidebarScene,
  inbox: inboxScene,
  'mini-apps': miniAppsScene,
  palette: paletteScene,
  reports: reportsScene,
  schedules: schedulesScene,
  settings: settingsScene,
  'side-panel': sidePanelScene,
  usage: usageScene,
  screen: screenScene,
  conversation: conversationScene,
  cards: cardsScene,
  grid: gridScene,
  project: projectScene,
}

const AREAS = Object.entries(PAGE_NAMES).filter(([, names]) => Object.keys(names).length > 0)

for (const [area, names] of AREAS) {
  test(`every name of the ${area} stands on screen with each of its facts`, async ({ page }) => {
    const scene = Object.entries(SCENES).find(([of]) => of === area)?.[1]
    if (!scene) throw new Error(`No scene draws the names of the ${area}`)
    expect(await neverDrawn(page, names, scene)).toEqual([])
  })
}
