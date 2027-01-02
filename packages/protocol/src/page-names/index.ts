import { SCREEN_NAMES } from './screen.js'
import { SIDEBAR_NAMES } from './sidebar.js'
import { CONVERSATION_NAMES } from './conversation.js'
import { CARDS_NAMES } from './cards.js'
import { INBOX_NAMES } from './inbox.js'
import { GRID_NAMES } from './grid.js'
import { PROJECT_NAMES } from './project.js'
import { SIDE_PANEL_NAMES } from './side-panel.js'
import { SETTINGS_NAMES } from './settings.js'
import { REPORTS_NAMES } from './reports.js'
import { PALETTE_NAMES } from './palette.js'
import { SCHEDULES_NAMES } from './schedules.js'
import { USAGE_NAMES } from './usage.js'
import { MINI_APPS_NAMES } from './mini-apps.js'

export { PLACED_PARTS, type PlacedPart } from './placed.js'

export const PAGE_NAMES = {
  screen: SCREEN_NAMES,
  sidebar: SIDEBAR_NAMES,
  conversation: CONVERSATION_NAMES,
  cards: CARDS_NAMES,
  inbox: INBOX_NAMES,
  grid: GRID_NAMES,
  project: PROJECT_NAMES,
  'side-panel': SIDE_PANEL_NAMES,
  settings: SETTINGS_NAMES,
  reports: REPORTS_NAMES,
  palette: PALETTE_NAMES,
  schedules: SCHEDULES_NAMES,
  usage: USAGE_NAMES,
  'mini-apps': MINI_APPS_NAMES,
} as const satisfies Record<string, Record<string, readonly string[]>>
