import { UPDATE_AGENT_CLIS, autoCompactOf, autoContinueOf, notifyPolicyOf, nudgeShares, shownTheme, type AutoCompact, type LookChoice, type UiPreferences, type UpdateStatus } from '@cc/protocol'
import { LAYOUT_GUIDE, LAYOUTS, layoutsToChoose, nameOfLayout } from '@cc/protocol/sidebar-layout'
import type { PreferencesTexts, PreferenceStays, PreferencePart } from '../../preferences/port.js'
import { cardWithdrawn, plainQuoted, cardDenied } from '../../kernel/tool-answers.js'
import { call } from '../../kernel/call-shape.js'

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

const named = ({ name, id }: LookChoice) => (name === id ? plainQuoted(name) : `${plainQuoted(name)} [${id}]`)

const listed = (looks: readonly LookChoice[]) => looks.map((c) => `${named(c)}${c.base ? ` (${c.base})` : ''}`).join(', ') || 'none'

const nothingIn = (look: LookChoice, says: readonly string[] | null): string => {
  if (look.path === null) return ''
  if (says === null) return ` No Centralu window answered, so nobody has looked at what in ${named(look)} does nothing; get_preferences page asks again.`
  return says.length ? `\nDoes nothing in ${named(look)}:\n${says.map((x) => `- ${plainQuoted(x, 300)}`).join('\n')}` : ` Everything in ${named(look)} is used.`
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
  appearance: 'Appearance', notifications: 'Notifications', autoCompact: 'Auto compact', idleSleep: 'Idle sleep', autoUpdates: 'Automatic updates', agentVersions: UPDATE_AGENT_CLIS, page: 'Page',
}

const STAYS: Record<PreferenceStays, string> = {
  approvalAndSound: 'the approval notification and the sound stay on', approval: 'it keeps notifying', sound: 'the sound stays on', update: 'it stays off',
}

export const PREFERENCES_TEXTS: Omit<PreferencesTexts, 'noWindow'> = {
  unread: (reason) => `Could not read the preferences: ${reason}`,
  settings: ({ prefs: p, levels, looks, folder, sleep, updates, versions }) => {
    const theme = looks.themes.find((c) => c.id === shownTheme(p))
    const page = looks.pages.find((c) => c.id === p.pages?.at(-1))
    const notify = notifyPolicyOf(p)
    return [
      'Appearance',
      `- Theme: ${theme ? named(theme) : "Centralu's own"}; to choose from (set_preferences theme): ${listed(looks.themes)}`,
      `- Page: ${page ? named(page) : "none, Centralu's own look"}; to choose from (set_preferences page): ${listed(looks.pages)}`,
      `- Colors, text size, fonts, line height and how each part looks are CSS in an HTML file in ${folder}: get_preferences guide "page" says how to write one`,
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
  issues: (issues) => `${issues}.`,
  idleSleep: 'idleSleepMinutes is a whole number of minutes, or "never".',
  notAgentCli: (tool, known) => `agentModels: ${plainQuoted(tool, 80)} is not an agent CLI on this computer; agent_status lists them (${known.join(', ') || 'none'}).`,
  emptyModel: 'agentModels: a model is empty; give its id as plain text.',
  modelHidden: 'agentModels has a control or formatting character in a model or effort; give plain text.',
  notSessionId: (id) => `${plainQuoted(id)} is not a session id; ${call('sessions', 'find')} names them.`,
  themeEmpty: 'The name is empty; get_preferences lists the themes and pages to choose from.',
  lookHidden: 'The name has a control or formatting character in it; give it as plain text.',
  severalLooks: (wanted, ids) => `Several are called ${plainQuoted(wanted)}; give one of their ids: ${ids.join(', ')}.`,
  noLook: (wanted, { themes, pages, folder }) => `Nothing is called ${plainQuoted(wanted)}. Themes: ${listed(themes)}. Pages: ${listed(pages)}. A new one is an HTML file in ${folder}.`,
  look: (look, on, says) => `${named(look)} is ${look.base ? `a theme (${look.base})` : 'a page'}, ${on ? 'on now' : 'not on'}. ${look.path ? `Its file: ${look.path}.${on ? ' A save of it shows at once.' : ''}` : 'It is part of Centralu and has no file.'}${nothingIn(look, says)}`,
  appearance: (now, set, putOn) => {
    const parts: string[] = putOn.map(({ look }) => (look ? `the ${look.base ? `theme ${named(look)} (${look.base})` : `page ${named(look)}`} is on${look.path ? `, from ${look.path}: a save shows at once` : ''}` : "no page is on: Centralu's own look"))
    if (set.includes('sendWithModifierEnter')) parts.push(`send with ${now.sendWithModifierEnter ? 'Ctrl+Enter (Enter breaks the line)' : 'Enter'}`)
    if (set.includes('agentModels')) parts.push(`models for started agents: ${agentModelsText(now.agentModels)}`)
    if (set.includes('foldedGroups')) parts.push(`${now.foldedGroups.length} sidebar ${now.foldedGroups.length === 1 ? 'group' : 'groups'} folded`)
    if (set.includes('sidebarLayout')) parts.push(`the sidebar is drawn by ${layoutShown(now.sidebarLayout?.now ?? null)}; Settings, Appearance takes the person back to the one before`)
    return `Now: ${parts.join('; ')}.${putOn.map(({ look, says }) => (look ? nothingIn(look, says) : '')).join('')}`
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
  shipped: (look) => `${named(look)} is part of Centralu; only a file of the person can be removed.`,
  lookRemoved: (look, keptAt, on) => `Removed ${named(look)}; its file is kept at ${keptAt} (move it back to restore it).${on ? " It was on; Centralu's own look shows now." : ''}`,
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
