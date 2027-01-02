import { UPDATE_AGENT_CLIS, autoCompactOf, autoContinueOf, notifyPolicyOf, nudgeShares, presetIdRefusal, TEXT_SIZES, THEME_TOKENS, type AutoCompact, type ThemeFileEntry, type UiPreferences, type UpdateStatus } from '@cc/protocol'
import { LAYOUT_GUIDE, LAYOUTS, layoutsToChoose, nameOfLayout } from '@cc/protocol/sidebar-layout'
import type { PreferencesTexts, PreferenceStays, PreferencePart } from '../../preferences/port.js'
import { cardWithdrawn, plainQuoted, cardDenied } from '../../kernel/tool-answers.js'
import { call } from '../../kernel/call-shape.js'
import { notPlain } from './words.js'

const onOff = (on: boolean) => (on ? 'on' : 'off')

function automatic(s: Pick<UpdateStatus, 'auto' | 'autoApply'>): string {
  if (s.auto && s.autoApply) return 'on'
  if (!s.auto && !s.autoApply) return 'off'
  return s.auto ? 'off (checking is on, installing is off)' : 'off (installing is on, checking is off)'
}

function autoCompactText(c: AutoCompact): string {
  if (!c.controlled) return "Centralu does not set when agents compact; each agent's own settings decide"
  const n = nudgeShares(c)
  const nudge = c.nudge ? `a session is told quietly to call ${call('sessions', 'compact')} at ${Math.round(n.first * 100)}% and ${Math.round(n.second * 100)}%` : 'a session is not told to compact itself'
  return `agents compact at ${Math.round(c.share * 100)}% of the model's window, set by Centralu; a session at rest is compacted over ${Math.round(c.idleShare * 100)}%; ${nudge}`
}

function themeFileLines(files: readonly ThemeFileEntry[], one?: string): string[] {
  const state = (f: ThemeFileEntry) => (f.broken ? ', unreadable' : f.problems.length ? `, ${f.problems.length} problems` : '')
  const lines = [
    files.length
      ? `- Theme files (set_preferences themeFile writes one, deleteThemeFile removes one): ${files.map((f) => `${plainQuoted(f.name)} [${f.id}] (${f.base}, ${Object.keys(f.tokens).length} tokens${state(f)})`).join(', ')}`
      : '- Theme files: none (set_preferences themeFile writes one)',
  ]
  if (one) {
    const f = files.find((x) => x.id === one.trim())
    if (!f) lines.push(`- Theme file ${plainQuoted(one)}: no such file`)
    else {
      lines.push(`- Theme file ${plainQuoted(f.name)} [${f.id}], ${f.base}${f.problems.length ? `; problems: ${f.problems.map((x) => plainQuoted(x, 200)).join(' ')}` : ''}`)
      lines.push(...Object.entries(f.tokens).map(([k, v]) => `  ${k}: ${plainQuoted(v, 400)}`))
      lines.push(`  Token keys to set: ${THEME_TOKENS.map((t) => t.key).join(', ')}`)
    }
  }
  return lines
}

function agentModelsText(models: UiPreferences['agentModels']): string {
  const parts = Object.entries(models ?? {}).flatMap(([tool, levels]) =>
    Object.entries(levels).flatMap(([level, c]) => (c ? [`${plainQuoted(tool, 80)} ${level}: ${plainQuoted(c.model, 200)}${c.effort ? ` (${plainQuoted(c.effort, 80)})` : ''}`] : [])),
  )
  return parts.length ? parts.join('; ') : 'none chosen (each project keeps its last choice)'
}

const layoutShown = (now: string | null): string => {
  if (now === null) return "Centralu's own look"
  const name = nameOfLayout(now)
  return name ? `the layout ${name}` : 'a layout file of the person'
}

const PARTS: Record<PreferencePart, string> = {
  appearance: 'Appearance', notifications: 'Notifications', autoCompact: 'Auto compact', idleSleep: 'Idle sleep', autoUpdates: 'Automatic updates', agentVersions: UPDATE_AGENT_CLIS, themeFile: 'Theme file',
}

const STAYS: Record<PreferenceStays, string> = {
  approvalAndSound: 'the approval notification and the sound stay on', approval: 'it keeps notifying', sound: 'the sound stays on', update: 'it stays off',
}

export const PREFERENCES_TEXTS: Omit<PreferencesTexts, 'noWindow'> = {
  unread: (reason) => `Could not read the preferences: ${reason}`,
  settings: ({ prefs: p, levels, choices, files, themeFile, sleep, updates, versions }) => {
    const named = (id: string) => {
      const c = choices.find((x) => x.id === id)
      return c ? `${plainQuoted(c.name)} [${c.id}]` : `[${plainQuoted(id)}] (no such theme; the stylesheet's own is shown)`
    }
    const notify = notifyPolicyOf(p)
    return [
      'Appearance',
      `- Theme mode: ${p.themeMode}; dark theme ${named(p.themeDark)}; light theme ${named(p.themeLight)}`,
      `- Themes to choose from (set_preferences theme): ${choices.map((c) => `${plainQuoted(c.name)} [${c.id}] (${c.base}${c.file ? ', a theme file' : ''})`).join(', ')}`,
      ...(files ? themeFileLines(files, themeFile) : []),
      `- Text size: ${p.textSize} (${TEXT_SIZES.join(', ')}; 1 is the default)`,
      `- Body font: ${p.bodyFont ? plainQuoted(p.bodyFont, 200) : "Centralu's own"}; code font: ${p.codeFont ? plainQuoted(p.codeFont, 200) : "Centralu's own"}`,
      `- Line height: ${p.lineHeight} (compact, normal, relaxed)`,
      `- Models for the agents a session starts (set_preferences agentModels): ${agentModelsText(p.agentModels)}`,
      'Notifications (set_preferences notifications)',
      `- Something waits for you (approval): ${onOff(notify.approval)}; even while Centralu is focused: ${onOff(notify.whenFocused)}; sound: ${onOff(notify.sound)}; turning the first off, or the sound while it notifies, asks the person`,
      'Auto compact (set_preferences autoCompact)',
      `- ${autoCompactText(autoCompactOf(p))}`,
      'Background',
      sleep ? `- Idle sessions sleep after: ${sleep.afterMinutes === null ? 'never' : `${sleep.afterMinutes} minutes`} (set_preferences idleSleepMinutes)` : '- Idle sleep: not available on this host',
      'Updates',
      updates
        ? `- Automatic updates (check, install, and apply when idle): ${automatic(updates)} (autoUpdate, asks the person to turn on); running ${updates.current}${updates.latest ? `, latest known ${updates.latest}${updates.newer ? ' (newer)' : ''}` : ''}`
        : '- Updates: not available on this host',
      versions ? `- ${UPDATE_AGENT_CLIS}: ${onOff(versions.autoApply)} (updateAgentClis, asks the person to turn on)` : '- Agent CLI versions: not available on this host',
      `- Continue a turn by itself after a usage limit resets: ${onOff(autoContinueOf(p).limit)} (continueAfterLimit); when the network or a lost sign-in is back: ${onOff(autoContinueOf(p).network)} (continueOnNetwork)`,
      'Interface',
      `- Send with Ctrl+Enter instead of Enter: ${onOff(p.sendWithModifierEnter)} (set_preferences sendWithModifierEnter)`,
      `- Sidebar groups folded: ${p.foldedGroups.length} (set_preferences foldedGroups folds or unfolds a session's children)`,
      `- Sidebar drawn by ${layoutShown(p.sidebarLayout?.now ?? null)} (set_preferences sidebarLayout takes one of these names, or a file: ${layoutsToChoose()}; get_preferences sidebarLayout "now" shows the file in use, to change it)`,
      "Limits on agents (set_agent_limits changes them, behind the person's card)",
      `- Levels of sessions in a project: ${levels}`,
    ].join('\n')
  },
  themeFileId: (id) => `themeFile.id ${plainQuoted(id)} is not a theme id: lowercase letters, digits and dashes, up to 60. Leave it out for a new file.`,
  themeFileIssues: (issues) => `themeFile: ${issues}.`,
  themeFileHidden: 'themeFile has a control or formatting character in its name or tokens; give plain text.',
  themeFileTooLarge: 'themeFile is too large to be a theme file; leave out the tokens you do not change.',
  presetId: (id) => `themeFile.id: ${presetIdRefusal(id)}`,
  textSize: `textSize is a number: one of ${TEXT_SIZES.join(', ')}.`,
  fontHidden: (key) => notPlain(key, 'a font family'),
  issues: (issues) => `${issues}.`,
  idleSleep: 'idleSleepMinutes is a whole number of minutes, or "never".',
  notAgentCli: (tool, known) => `agentModels: ${plainQuoted(tool, 80)} is not an agent CLI on this computer; agent_status lists them (${known.join(', ') || 'none'}).`,
  emptyModel: 'agentModels: a model is empty; give its id as plain text.',
  modelHidden: 'agentModels has a control or formatting character in a model or effort; give plain text.',
  notSessionId: (id) => `${plainQuoted(id)} is not a session id; ${call('sessions', 'find')} names them.`,
  themeEmpty: 'theme is empty; get_preferences lists the themes to choose from.',
  themeHidden: 'theme has a control or formatting character in it; give its id or name as plain text.',
  severalThemes: (wanted, ids) => `Several themes are called ${plainQuoted(wanted)}; give one of their ids: ${ids.join(', ')}.`,
  noTheme: (wanted, choices) => `No theme is called ${plainQuoted(wanted)}. Choose one of: ${choices.map((c) => `${plainQuoted(c.name)} [${c.id}]`).join(', ')}.`,
  themeFileWritten: (f) => {
    const problems = f.problems.length ? ` Problems the reader found, skipped when applied: ${f.problems.map((x) => plainQuoted(x, 200)).join(' ')}` : ''
    return `Wrote the theme file ${plainQuoted(f.name)} [${f.id}] (${f.base}, ${Object.keys(f.tokens).length} tokens).${problems}`
  },
  appearance: (now, set, theme) => {
    const parts: string[] = []
    if (theme) {
      const side = theme.base === 'dark' ? now.themeDark : now.themeLight
      parts.push(`theme ${plainQuoted(theme.name)} [${side}] (the ${theme.base} theme, shown now; mode ${now.themeMode})`)
    }
    if (set.includes('textSize')) parts.push(`text size ${now.textSize}`)
    if (set.includes('bodyFont')) parts.push(`body font ${now.bodyFont ? plainQuoted(now.bodyFont, 200) : "Centralu's own"}`)
    if (set.includes('codeFont')) parts.push(`code font ${now.codeFont ? plainQuoted(now.codeFont, 200) : "Centralu's own"}`)
    if (set.includes('lineHeight')) parts.push(`line height ${now.lineHeight}`)
    if (set.includes('sendWithModifierEnter')) parts.push(`send with ${now.sendWithModifierEnter ? 'Ctrl+Enter (Enter breaks the line)' : 'Enter'}`)
    if (set.includes('agentModels')) parts.push(`models for started agents: ${agentModelsText(now.agentModels)}`)
    if (set.includes('foldedGroups')) parts.push(`${now.foldedGroups.length} sidebar ${now.foldedGroups.length === 1 ? 'group' : 'groups'} folded`)
    if (set.includes('sidebarLayout')) parts.push(`the sidebar is drawn by ${layoutShown(now.sidebarLayout?.now ?? null)}; Settings, Appearance takes the person back to the one before`)
    return `Now: ${parts.join('; ')}.`
  },
  modelNotListed: (tool, model) => `Note: ${plainQuoted(model, 200)} is not in ${tool}'s current list (agent_models); saved as typed.`,
  effortNotListed: (effort, model, efforts) => `Note: ${plainQuoted(effort, 80)} is not in the current efforts of ${plainQuoted(model, 200)} (${efforts.map((e) => plainQuoted(e, 40)).join(', ')}); saved as typed.`,
  notifications: (now) => `Now: notifications: something waits for the person ${onOff(now.approval)}, even while focused ${onOff(now.whenFocused)}, sound ${onOff(now.sound)}.`,
  autoCompact: (now) => `Now: ${autoCompactText(now)}. It reaches a running session when its process next starts.`,
  idleSleepNow: (after) => `Idle sessions sleep after ${after === null ? 'never' : `${after} minutes`}.`,
  autoUpdatesOn: 'Automatic updates are on.',
  autoUpdates: (now) => `Automatic updates are ${automatic(now)}.`,
  autoUpdatesHalf: (now) => `Automatic updates are now ${automatic(now)}.`,
  agentVersions: (on) => `${UPDATE_AGENT_CLIS}: ${onOff(on)}.`,
  notThemeFileId: (id) => `${plainQuoted(id)} is not a theme file id; get_preferences lists them.`,
  noThemeFile: (id) => `No theme file [${id}]; get_preferences lists them.`,
  themeFileRemoved: (id, keptAt, back) => `Removed the theme file [${id}]; it is kept at ${plainQuoted(keptAt, 300)} (move it back to restore it).${back ? ' A side that showed it is back on its preset.' : ''}`,
  layout: (now, part) =>
    part === 'rules'
      ? LAYOUT_GUIDE
      : [
          `The sidebar is drawn by ${layoutShown(now)}${now ? '' : ', here written as a layout file'}. To change it, give set_preferences sidebarLayout the whole file again. The rules, for more than a size, a color or an order: get_preferences sidebarLayout "rules".`,
          '',
          now ?? LAYOUTS.centralu.text,
        ].join('\n'),
  noSuchLayout: (name) => `The sidebar stays as it is. ${JSON.stringify(name.slice(0, 60))} is no layout. Layouts: ${Object.keys(LAYOUTS).join(', ')}, or a layout file as text.`,
  layoutFaults: (faults) => `The sidebar stays as it is. ${faults.map((f) => `Line ${f.line}: ${f.reason}`).join('\n')}`,
  layoutWarnings: (warnings) => `Warning: ${warnings.join(' ')}`,
  themeNotPicked: (why) => `Theme: not picked. ${why}`,
  failed: (part, why) => `${PARTS[part]}: ${why}`,
  answer: (done, failed) => [...done, ...(failed.length ? [`Not changed: ${failed.join(' ')}`] : [])].join('\n'),
  denied: (stays) => cardDenied(STAYS[stays]),
  withdrawn: cardWithdrawn('that change was not made'),
  nothingRestarted: 'No session that has been quiet for a minute runs an older agent CLI than the one installed; nothing was restarted.',
  restarted: (restarted, busy) => {
    const left = busy.length ? ` ${busy.length === 1 ? '1 session is' : `${busy.length} sessions are`} busy and left as ${busy.length === 1 ? 'it is' : 'they are'} (${busy.join(', ')}); with "${UPDATE_AGENT_CLIS}" on they move once idle.` : ''
    return `Restarted ${restarted.length === 1 ? '1 idle session' : `${restarted.length} idle sessions`} on the installed agent CLI${restarted.length ? ` (${restarted.join(', ')})` : ''}.${left}`
  },
}
