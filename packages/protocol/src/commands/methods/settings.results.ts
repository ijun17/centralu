import { z } from 'zod'
import { GridPanel, UiPreferences } from '../../entities.js'
import { ThemeFileEntry } from '../../theme.js'

export const settingsResults = {
  'workspace.save': z.object({ ok: z.literal(true) }),
  'workspace.load': z.record(z.string(), z.unknown()).nullable(),
  'grid.get': z.array(GridPanel),
  'grid.set': z.array(GridPanel),
  'prefs.get': UiPreferences,
  'prefs.set': UiPreferences,
  'themes.list': z.array(ThemeFileEntry),
  'themes.save': ThemeFileEntry,
  'themes.import': ThemeFileEntry,
  'themes.remove': z.object({ removed: z.boolean(), keptAt: z.string().nullable() }),
  'themes.resolve': z.object({ path: z.string() }),
} as const
