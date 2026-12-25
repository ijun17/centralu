import type { UiPreferences } from '@cc/protocol'

export type PreferenceReach =
  | { tool: 'set_preferences' | 'set_agent_limits'; field: string }
  | { excluded: string }

export const PREFERENCE_COVERAGE: Record<keyof UiPreferences, PreferenceReach> = {
  sendWithModifierEnter: { tool: 'set_preferences', field: 'sendWithModifierEnter' },
  themeMode: { tool: 'set_preferences', field: 'theme' },
  themeDark: { tool: 'set_preferences', field: 'theme' },
  themeLight: { tool: 'set_preferences', field: 'theme' },
  accent: { excluded: 'Gone from the product (2026-10-20): Settings does not offer it, so there is nothing to set.' },
  bodyFont: { tool: 'set_preferences', field: 'bodyFont' },
  codeFont: { tool: 'set_preferences', field: 'codeFont' },
  lineHeight: { tool: 'set_preferences', field: 'lineHeight' },
  textSize: { tool: 'set_preferences', field: 'textSize' },
  sessionTools: { excluded: 'Not a setting any more (2026-10-20): always on, Settings does not offer it.' },
  agentCeiling: { excluded: 'Nothing enforces it (no limit on sessions running at once, a warning only), so there is nothing to set.' },
  agentDepth: { tool: 'set_agent_limits', field: 'levels' },
  agentModels: { tool: 'set_preferences', field: 'agentModels' },
  hubAuto: {
    excluded: 'No set_preferences field yet: the call the window makes (prefs.set, and machines.hubAuto for a linked machine) turns it on or off with no card, with the limited credential too (owner decision 2026-11-05, method-rights.ts).',
  },
  continueAfterLimit: { tool: 'set_preferences', field: 'continueAfterLimit' },
  continueOnNetwork: { tool: 'set_preferences', field: 'continueOnNetwork' },
  foldedGroups: { tool: 'set_preferences', field: 'foldedGroups' },
  sidebarLayout: { tool: 'set_preferences', field: 'sidebarLayout' },
  notifyPolicy: { tool: 'set_preferences', field: 'notifications' },
  autoCompact: { tool: 'set_preferences', field: 'autoCompact' },
}

export const NOTIFY_SWITCHES_RETIRED: readonly string[] = ['error', 'done', 'allDone']
