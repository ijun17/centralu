import { z } from 'zod'
import { autoCompactOf, autoContinueOf, notifyPolicyOf, nudgeShares, presetIdRefusal, TEXT_SIZES, THEME_TOKENS, type AutoCompact, type ThemeFileEntry, type UiPreferences, type UpdateStatus } from '@cc/protocol'
import { trimmed } from '../../json-value.js'
import type { PreferencesRequest, PreferencesTexts, PreferenceStays, PreferencePart } from '../../sessions/preferences-flow.js'
import { levelsAllowed } from '../../sessions/levels.js'
import { cardWithdrawn, plainQuoted } from '../../tool-answers.js'
import { call, FILL } from '../../call-shape.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'
import { proposalRefusal } from './words.js'

/*
 * The person's preferences, through the window's own calls (#1219): only the reversible settings the window offers have a
 * field; trust, approval rules and what widens agents' reach have none. And proposing a skill, which the person approves.
 */

const flow = (req: PreferencesRequest, ctx: ToolContext) => answered(ctx.ops.preferences?.(req, ctx.signal), 'This session cannot change preferences.')

const CHANGES = z
    .object({
      theme: z.string().optional().describe('A theme by id or name. It sets the dark or light side by its base and shows that side.'),
      textSize: z.number().optional().describe('0.85, 0.925, 1, 1.1 or 1.25; another number lands on the nearest.'),
      bodyFont: z.string().optional().describe('A font family; empty for the default.'),
      codeFont: z.string().optional().describe('A font family; empty for the default.'),
      lineHeight: z.enum(['compact', 'normal', 'relaxed']).optional(),
      idleSleepMinutes: z.union([z.number().int().positive(), z.literal('never')]).optional().describe('Minutes before an idle session sleeps, or "never".'),
      autoUpdate: z.boolean().optional().describe('Automatic updates: check for, install, and apply a newer Centralu when idle.'),
      moveIdleSessionsToNewAgentCli: z.boolean().optional(),
      sendWithModifierEnter: z.boolean().optional().describe('Send a message with Ctrl+Enter (or Cmd+Enter) instead of Enter.'),
      continueAfterLimit: z.boolean().optional().describe('Continue a turn a usage limit stopped once it resets.'),
      continueOnNetwork: z.boolean().optional().describe('Continue a turn the network stopped once it is back.'),
      foldedGroups: z
        .object({
          fold: z.array(z.string()).max(50).optional().describe('Sessions whose children to fold away in the sidebar.'),
          unfold: z.array(z.string()).max(50).optional().describe('Sessions whose children to show again.'),
        })
        .strict()
        .optional()
        .describe('Which sidebar groups of children are folded; the rest stay as they are.'),
      agentModels: z
        .record(
          z.string(),
          z.object({
            light: z.object({ model: z.string().min(1), effort: z.string().optional() }).nullable().optional(),
            standard: z.object({ model: z.string().min(1), effort: z.string().optional() }).nullable().optional(),
            heavy: z.object({ model: z.string().min(1), effort: z.string().optional() }).nullable().optional(),
          }).strict(),
        )
        .optional()
        .describe(`The model (and effort) ${call('sessions', 'start', { difficulty: FILL })} runs, per tool then light, standard or heavy; null clears one. The rest stay.`),
      themeFile: z
        .object({
          id: z.string().optional().describe('An existing theme file to replace; leave out to make a new file named after the theme.'),
          name: z.string().describe('The theme name, 1 to 80 characters.'),
          base: z.enum(['dark', 'light']),
          tokens: z.record(z.string(), z.string()).describe('Token key to CSS value (get_preferences themeFile shows the keys); a token left out keeps its preset value.'),
        })
        .strict()
        .optional()
        .describe('Writes a theme file as Settings does; pick it afterwards with theme (its id or name).'),
      deleteThemeFile: z.string().optional().describe('The id of a theme file to remove (kept in the themes folder under .removed); a side that showed it goes back to its preset.'),
      notifications: z
        .object({
          approval: z.boolean().optional().describe('Notify when an agent is blocked on an approval.'),
          done: z.boolean().optional().describe('Notify when a session finishes out of sight.'),
          whenFocused: z.boolean().optional().describe('Notify even while the app is focused.'),
          sound: z.boolean().optional(),
        })
        .strict()
        .optional()
        .describe('The notification switches to change; the rest stay.'),
      autoCompact: z
        .object({
          controlled: z.boolean().optional().describe("Whether Centralu sets when agents compact (default on); off, each agent's own settings decide."),
          share: z.number().optional().describe("Share of the model's window to compact at, 0.2 to 0.95 (default 0.65)."),
          idleShare: z.number().optional().describe('Share over which a session at rest for 10 minutes is compacted by Centralu, 0.1 to 0.95 (default 0.4).'),
          nudge: z.boolean().optional().describe(`Whether Centralu quietly tells a session to call ${call('sessions', 'compact')} as its context grows (default on).`),
          nudgeFirst: z.number().optional().describe('Share of the window for the first notice, 0.1 to 0.9 (default 0.45).'),
          nudgeSecond: z.number().nullable().optional().describe('Share for the second notice, 0.15 to 0.9 and 5+ points below share; null for the default, 10 points below share.'),
        })
        .strict()
        .optional()
        .describe('When agents compact by themselves.'),
    })

export const PREFERENCES = [
  command('preferences', {
    name: 'get_preferences',
    about:
      "Reads the person's settings: theme and the themes to choose from (theme files with their problems), text size, fonts, line height, the notification switches, idle sleep, automatic updates, the models for started agents.",
    args: z.object({ themeFile: z.string().optional().describe('A theme file id: shows that file in full (its tokens and problems), to edit it with set_preferences themeFile.') }),
    run: (args, ctx) => flow({ action: 'get', ...(trimmed(args.themeFile) ? { themeFile: trimmed(args.themeFile) } : {}) }, ctx),
  }),
  command('preferences', {
    name: 'set_preferences',
    about:
      'Changes settings the window offers, as it does; give only what changes (get_preferences shows the values and the choices). ' +
      'Turning on autoUpdate, or turning off the approval notification (or the sound while it notifies), asks the person first; the rest act at once.',
    asks: () => 'to change their settings',
    args: CHANGES,
    run: (changes, ctx) =>
      Object.values(changes).some((v) => v !== undefined && !(typeof v === 'object' && Object.values(v).every((x) => x === undefined)))
        ? flow({ action: 'set', changes }, ctx)
        : { text: `Nothing to change: give at least one of ${Object.keys(CHANGES.shape).join(', ')}.`, isError: true },
  }),
  command('preferences', {
    name: 'propose_skill',
    about:
      'Proposes a reusable working procedure (a skill) to the person, when the same request keeps coming or you find a way of working that is this person\'s own. ' +
      'It saves nothing itself. If the person approves, the skill is saved and this session restarts; from then on it is carried in your system prompt. ' +
      'A hook (something run on an event) is not a skill: do not propose one.',
    args: z.object({
      name: z.string().describe('Skill name (for example, weekly-report): letters, digits, hyphens and underscores, 32 characters or fewer.'),
      content: z.string().describe('The procedure, 2,000 characters or fewer: when to use it, then the steps. Keep only what matters: it rides in every request.'),
      why: z.string().optional().describe('A short note on why it is needed: what the person judges the proposal by.'),
    }),
    run: async (args, ctx) => {
      const spec = { name: args.name.trim(), content: args.content, why: args.why }
      if (!spec.name || !spec.content.trim()) return { text: 'Give name and content: a procedure with no name cannot be found, and one with no content is not a procedure.', isError: true }
      const r = await ctx.ops.proposeSkill(spec)
      if (!r.ok) return { text: `Could not propose it: ${proposalRefusal(r.refused)}`, isError: true }
      return {
        text:
          `Proposed the "${spec.name}" skill. An approval card appeared on screen, and once the person approves it, it is saved and ` +
          'this session restarts; after the restart, the conversation continues and the skill is in your system prompt. It has no effect until approved.',
      }
    },
  }),
]

const onOff = (on: boolean) => (on ? 'on' : 'off')

/** "Automatic updates" as Settings shows it: on when checking and applying both are, and which half is on otherwise */
function automatic(s: Pick<UpdateStatus, 'auto' | 'autoApply'>): string {
  if (s.auto && s.autoApply) return 'on'
  if (!s.auto && !s.autoApply) return 'off'
  return s.auto ? 'off (checking is on, installing is off)' : 'off (installing is on, checking is off)'
}

/** The setting in a line */
function autoCompactText(c: AutoCompact): string {
  if (!c.controlled) return "Centralu does not set when agents compact; each agent's own settings decide"
  const n = nudgeShares(c)
  const nudge = c.nudge ? `a session is told quietly to call ${call('sessions', 'compact')} at ${Math.round(n.first * 100)}% and ${Math.round(n.second * 100)}%` : 'a session is not told to compact itself'
  return `agents compact at ${Math.round(c.share * 100)}% of the model's window, set by Centralu; a session at rest is compacted over ${Math.round(c.idleShare * 100)}%; ${nudge}`
}

/** The theme files in get_preferences: a line for all, and one in full when asked for */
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

/** The models chosen for started agents, in a line */
function agentModelsText(models: UiPreferences['agentModels']): string {
  const parts = Object.entries(models ?? {}).flatMap(([tool, levels]) =>
    Object.entries(levels).flatMap(([level, c]) => (c ? [`${plainQuoted(tool, 80)} ${level}: ${plainQuoted(c.model, 200)}${c.effort ? ` (${plainQuoted(c.effort, 80)})` : ''}`] : [])),
  )
  return parts.length ? parts.join('; ') : 'none chosen (each project keeps its last choice)'
}

const PARTS: Record<PreferencePart, string> = {
  appearance: 'Appearance', notifications: 'Notifications', autoCompact: 'Auto compact', idleSleep: 'Idle sleep', autoUpdates: 'Automatic updates', agentVersions: 'Agent CLI versions', themeFile: 'Theme file',
}

const STAYS: Record<PreferenceStays, string> = {
  approvalAndSound: 'the approval notification and the sound stay on', approval: 'it keeps notifying', sound: 'the sound stays on', update: 'it stays off',
}

/** The preference commands' answers (`PreferencesTexts`); the host's lack of window calls is said once for every flow (texts.ts) */
export const PREFERENCES_TEXTS: Omit<PreferencesTexts, 'noWindow'> = {
  unread: (reason) => `Could not read the preferences: ${reason}`,
  settings: ({ prefs: p, choices, files, themeFile, sleep, updates, versions }) => {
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
      `- Body font: ${p.bodyFont ? plainQuoted(p.bodyFont, 200) : "the app's own"}; code font: ${p.codeFont ? plainQuoted(p.codeFont, 200) : "the app's own"}`,
      `- Line height: ${p.lineHeight} (compact, normal, relaxed)`,
      `- Models for the agents a session starts (set_preferences agentModels): ${agentModelsText(p.agentModels)}`,
      'Notifications (set_preferences notifications)',
      `- Approval needed: ${onOff(notify.approval)}; a session finishes out of sight: ${onOff(notify.done)}; even while the app is focused: ${onOff(notify.whenFocused)}; sound: ${onOff(notify.sound)}; turning the approval one off, or the sound while it notifies, asks the person`,
      'Auto compact (set_preferences autoCompact)',
      `- ${autoCompactText(autoCompactOf(p))}`,
      'Background',
      sleep ? `- Idle sessions sleep after: ${sleep.afterMinutes === null ? 'never' : `${sleep.afterMinutes} minutes`} (set_preferences idleSleepMinutes)` : '- Idle sleep: not available on this host',
      'Updates',
      updates
        ? `- Automatic updates (check, install, and apply when idle): ${automatic(updates)} (autoUpdate, asks the person to turn on); running ${updates.current}${updates.latest ? `, latest known ${updates.latest}${updates.newer ? ' (newer)' : ''}` : ''}`
        : '- Updates: not available on this host',
      versions ? `- Move idle sessions to a newly installed agent CLI: ${onOff(versions.autoApply)} (moveIdleSessionsToNewAgentCli)` : '- Agent CLI versions: not available on this host',
      `- Continue a turn by itself after a usage limit resets: ${onOff(autoContinueOf(p).limit)} (continueAfterLimit); when the network is back: ${onOff(autoContinueOf(p).network)} (continueOnNetwork)`,
      'Interface',
      `- Send with Ctrl+Enter instead of Enter: ${onOff(p.sendWithModifierEnter)} (set_preferences sendWithModifierEnter)`,
      `- Sidebar groups folded: ${p.foldedGroups.length} (set_preferences foldedGroups folds or unfolds a session's children)`,
      "Limits on agents (set_agent_limits changes them, behind the person's card)",
      `- Levels of sessions in a project: ${levelsAllowed(p)}`,
    ].join('\n')
  },
  themeFileId: (id) => `themeFile.id ${plainQuoted(id)} is not a theme id: lowercase letters, digits and dashes, up to 60. Leave it out for a new file.`,
  themeFileIssues: (issues) => `themeFile: ${issues}.`,
  themeFileHidden: 'themeFile has a control or formatting character in its name or tokens; give plain text.',
  themeFileTooLarge: 'themeFile is too large to be a theme file; leave out the tokens you do not change.',
  presetId: (id) => `themeFile.id: ${presetIdRefusal(id)}`,
  textSize: `textSize is a number: one of ${TEXT_SIZES.join(', ')}.`,
  fontHidden: (key) => `${key} has a control or formatting character in it; give a font family as plain text.`,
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
  // What `prefs.set` left, for the fields this call set: the record the host wrote, not what was asked
  appearance: (now, set, theme) => {
    const parts: string[] = []
    if (theme) {
      const side = theme.base === 'dark' ? now.themeDark : now.themeLight
      parts.push(`theme ${plainQuoted(theme.name)} [${side}] (the ${theme.base} theme, shown now; mode ${now.themeMode})`)
    }
    if (set.includes('textSize')) parts.push(`text size ${now.textSize}`)
    if (set.includes('bodyFont')) parts.push(`body font ${now.bodyFont ? plainQuoted(now.bodyFont, 200) : "the app's own"}`)
    if (set.includes('codeFont')) parts.push(`code font ${now.codeFont ? plainQuoted(now.codeFont, 200) : "the app's own"}`)
    if (set.includes('lineHeight')) parts.push(`line height ${now.lineHeight}`)
    if (set.includes('sendWithModifierEnter')) parts.push(`send with ${now.sendWithModifierEnter ? 'Ctrl+Enter (Enter breaks the line)' : 'Enter'}`)
    if (set.includes('agentModels')) parts.push(`models for started agents: ${agentModelsText(now.agentModels)}`)
    if (set.includes('foldedGroups')) parts.push(`${now.foldedGroups.length} sidebar ${now.foldedGroups.length === 1 ? 'group' : 'groups'} folded`)
    return `Now: ${parts.join('; ')}.`
  },
  modelNotListed: (tool, model) => `Note: ${plainQuoted(model, 200)} is not in ${tool}'s current list (agent_models); saved as typed.`,
  effortNotListed: (effort, model, efforts) => `Note: ${plainQuoted(effort, 80)} is not in the current efforts of ${plainQuoted(model, 200)} (${efforts.map((e) => plainQuoted(e, 40)).join(', ')}); saved as typed.`,
  notifications: (now) => `Now: notifications: approval ${onOff(now.approval)}, a session finishes out of sight ${onOff(now.done)}, even while focused ${onOff(now.whenFocused)}, sound ${onOff(now.sound)}.`,
  autoCompact: (now) => `Now: ${autoCompactText(now)}. It reaches a running session when its process next starts.`,
  idleSleepNow: (after) => `Idle sessions sleep after ${after === null ? 'never' : `${after} minutes`}.`,
  autoUpdatesOn: 'Automatic updates are on.',
  autoUpdates: (now) => `Automatic updates are ${automatic(now)}.`,
  autoUpdatesHalf: (now) => `Automatic updates are now ${automatic(now)}.`,
  agentVersions: (on) => `Moving idle sessions to a newly installed agent CLI is ${onOff(on)}.`,
  notThemeFileId: (id) => `${plainQuoted(id)} is not a theme file id; get_preferences lists them.`,
  noThemeFile: (id) => `No theme file [${id}]; get_preferences lists them.`,
  themeFileRemoved: (id, keptAt, back) => `Removed the theme file [${id}]; it is kept at ${plainQuoted(keptAt, 300)} (move it back to restore it).${back ? ' A side that showed it is back on its preset.' : ''}`,
  themeNotPicked: (why) => `Theme: not picked. ${why}`,
  failed: (part, why) => `${PARTS[part]}: ${why}`,
  answer: (done, failed) => [...done, ...(failed.length ? [`Not changed: ${failed.join(' ')}`] : [])].join('\n'),
  denied: (stays) => `The person did not approve it, so ${STAYS[stays]}. Do not ask again unless they tell you to.`,
  withdrawn: cardWithdrawn('that change was not made'),
  nothingRestarted: 'No session that has been quiet for a minute runs an older agent CLI than the one installed; nothing was restarted.',
  restarted: (restarted, busy) => {
    const left = busy.length ? ` ${busy.length === 1 ? '1 session is' : `${busy.length} sessions are`} busy and left as ${busy.length === 1 ? 'it is' : 'they are'} (${busy.join(', ')}); with "Move idle sessions to a newly installed agent CLI" on they move once idle.` : ''
    return `Restarted ${restarted.length === 1 ? '1 idle session' : `${restarted.length} idle sessions`} on the installed agent CLI${restarted.length ? ` (${restarted.join(', ')})` : ''}.${left}`
  },
}
