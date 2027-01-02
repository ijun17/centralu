import type { UiPreferences } from '@cc/protocol'

export type PreferenceReach =
  | { tool: 'set_preferences' | 'set_agent_limits'; field: string }
  | { excluded: string }

const TEXT_IN_PAGE = 'Not a setting any more (2027-01): the text is CSS in a page, and a value set before was carried into one.'

export const PREFERENCE_COVERAGE: Record<keyof UiPreferences, PreferenceReach> = {
  sendWithModifierEnter: { tool: 'set_preferences', field: 'sendWithModifierEnter' },
  themeMode: { tool: 'set_preferences', field: 'theme' },
  themeDark: { tool: 'set_preferences', field: 'theme' },
  themeLight: { tool: 'set_preferences', field: 'theme' },
  accent: { excluded: 'Gone from the product (2026-10-20): Settings does not offer it, so there is nothing to set.' },
  bodyFont: { excluded: TEXT_IN_PAGE },
  codeFont: { excluded: TEXT_IN_PAGE },
  lineHeight: { excluded: TEXT_IN_PAGE },
  textSize: { excluded: TEXT_IN_PAGE },
  sessionTools: { excluded: 'Not a setting any more (2026-10-20): always on, Settings does not offer it.' },
  agentCeiling: { excluded: 'Nothing enforces it (no limit on sessions running at once, a warning only), so there is nothing to set.' },
  agentDepth: { tool: 'set_agent_limits', field: 'levels' },
  agentModels: { tool: 'set_preferences', field: 'agentModels' },
  continueAfterLimit: { tool: 'set_preferences', field: 'continueAfterLimit' },
  continueOnNetwork: { tool: 'set_preferences', field: 'continueOnNetwork' },
  sleepAfterMinutes: { tool: 'set_preferences', field: 'idleSleepMinutes' },
  updateAgentClis: { tool: 'set_preferences', field: 'updateAgentClis' },
  foldedGroups: { tool: 'set_preferences', field: 'foldedGroups' },
  pages: { tool: 'set_preferences', field: 'page' },
  sidebarLayout: { tool: 'set_preferences', field: 'sidebarLayout' },
  notifyPolicy: { tool: 'set_preferences', field: 'notifications' },
  autoCompact: { tool: 'set_preferences', field: 'autoCompact' },
}

export const NOTIFY_SWITCHES_RETIRED: readonly string[] = ['error', 'done', 'allDone']
