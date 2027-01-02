import { z } from 'zod'
import { GridPanel, HubSettingsStamp, UiPreferencesPatch } from '../../entities.js'
import { PageFileName } from '../../theme.js'

export const settingsParams = {
  'workspace.save': z.object({ layout: z.record(z.string(), z.unknown()) }),
  'workspace.load': z.object({}),
  'grid.get': z.object({}),
  'grid.set': z.object({ panels: z.array(GridPanel).max(256) }),
  'prefs.get': z.object({}),
  'prefs.set': z.object({ patch: UiPreferencesPatch, stamp: HubSettingsStamp.optional() }),
  'pages.list': z.object({}),
  'pages.remove': z.object({ name: PageFileName }),
  'pages.ask': z.object({ name: PageFileName }),
  'pages.answer': z.object({ requestId: z.string(), says: z.array(z.string().max(500)).max(50) }),
} as const
