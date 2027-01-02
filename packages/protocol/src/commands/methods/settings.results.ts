import { z } from 'zod'
import { GridPanel, UiPreferences } from '../../entities.js'
import { PageFolder } from '../../theme.js'

export const settingsResults = {
  'workspace.save': z.object({ ok: z.literal(true) }),
  'workspace.load': z.record(z.string(), z.unknown()).nullable(),
  'grid.get': z.array(GridPanel),
  'grid.set': z.array(GridPanel),
  'prefs.get': UiPreferences,
  'prefs.set': UiPreferences,
  'pages.list': PageFolder,
  'pages.remove': z.object({ keptAt: z.string().nullable() }),
  'pages.ask': z.object({ says: z.array(z.string()).nullable() }),
  'pages.answer': z.object({ ok: z.literal(true) }),
} as const
