import { z } from 'zod'
import { GridPanel, HubSettingsStamp, UiPreferencesPatch } from '../../entities.js'
import { ThemeFileContent, ThemeId } from '../../theme.js'

export const settingsParams = {
  'workspace.save': z.object({ layout: z.record(z.string(), z.unknown()) }),
  'workspace.load': z.object({}),
  'grid.get': z.object({ tagged: z.literal(true).optional() }),
  'grid.set': z.object({ panels: z.array(GridPanel).max(256) }),
  'prefs.get': z.object({}),
  'prefs.set': z.object({ patch: UiPreferencesPatch, stamp: HubSettingsStamp.optional() }),
  'themes.list': z.object({}),
  'themes.save': z.object({ id: ThemeId.nullable(), content: ThemeFileContent }),
  'themes.import': z.object({ path: z.string() }),
  'themes.remove': z.object({ id: ThemeId }),
  'themes.resolve': z.object({ id: ThemeId }),
} as const
