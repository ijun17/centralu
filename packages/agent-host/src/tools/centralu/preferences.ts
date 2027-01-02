import { z } from 'zod'
import { trimmed } from '../../kernel/json-value.js'
import { call, FILL } from '../../kernel/call-shape.js'
import { flowAnswer, command, proposal } from './command.js'

const CHANGES = z
    .object({
      theme: z.string().optional().describe('A theme by id or name. It sets the dark or light side by its base and shows that side.'),
      textSize: z.number().optional().describe('0.85, 0.925, 1, 1.1 or 1.25; another number lands on the nearest.'),
      bodyFont: z.string().optional().describe('A font family; empty for the default.'),
      codeFont: z.string().optional().describe('A font family; empty for the default.'),
      lineHeight: z.enum(['compact', 'normal', 'relaxed']).optional(),
      idleSleepMinutes: z.union([z.number().int().positive(), z.literal('never')]).optional().describe('Minutes before an idle session sleeps, or "never".'),
      autoUpdate: z.boolean().optional().describe('Automatic updates: check for, install, and apply a newer Centralu when idle.'),
      updateAgentClis: z.boolean().optional(),
      sendWithModifierEnter: z.boolean().optional().describe('Send a message with Ctrl+Enter (or Cmd+Enter) instead of Enter.'),
      continueAfterLimit: z.boolean().optional().describe('Continue a turn a usage limit stopped once it resets.'),
      continueOnNetwork: z.boolean().optional().describe('Continue a turn the network or a lost sign-in stopped once it is back.'),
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
        .describe(`The model (and effort) ${call('sessions', 'create_sub', { difficulty: FILL })} runs, per tool then light, standard or heavy; null clears one. The rest stay.`),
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
      sidebarLayout: z.string().optional().describe('Draws the sidebar: the name of a layout get_preferences lists, or a layout file as text (get_preferences sidebarLayout shows the one in use); empty for Centralu\'s own.'),
      deleteThemeFile: z.string().optional().describe('The id of a theme file to remove (kept in the themes folder under .removed); a side that showed it goes back to its preset.'),
      notifications: z
        .object({
          approval: z.boolean().optional().describe('Notify when something waits for the person: approvals, questions, errors, mail, requests from programs.'),
          whenFocused: z.boolean().optional().describe('Notify even while Centralu is focused.'),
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

const FOUND_BY = ['sidebar', 'layout', 'appearance', 'look']

export const PREFERENCES = [
  command('preferences', {
    name: 'get_preferences',
    about:
      "Reads the person's settings: theme and the themes to choose from (theme files with their problems), text size, fonts, line height, the notification switches, idle sleep, automatic updates, the models for started agents.",
    args: z.object({ themeFile: z.string().optional().describe('A theme file id: shows that file in full (its tokens and problems), to edit it with set_preferences themeFile.'), sidebarLayout: z.enum(['now', 'rules']).optional().describe('Only the sidebar\'s layout: "now" is the file that draws it, to change it; "rules" is how to write one.') }),
    tags: FOUND_BY,
    run: (args, ctx) => flowAnswer(ctx.preferences.get(trimmed(args.themeFile), args.sidebarLayout)),
  }),
  command('preferences', {
    name: 'set_preferences',
    about:
      'Changes settings the window offers, as it does; give only what changes (get_preferences shows the values and the choices). ' +
      'Turning on autoUpdate or updateAgentClis, or turning off the approval notification (or the sound while it notifies), asks the person first; the rest act at once.',
    tags: FOUND_BY,
    asks: () => 'to change their settings',
    args: CHANGES,
    run: (changes, ctx) =>
      Object.values(changes).some((v) => v !== undefined && !(typeof v === 'object' && Object.values(v).every((x) => x === undefined)))
        ? flowAnswer(ctx.preferences.set(ctx.sessionId, changes, ctx.signal))
        : { text: `Nothing to change: give at least one of ${Object.keys(CHANGES.shape).join(', ')}.`, isError: true },
  }),
  proposal('preferences', {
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
    proposed: (a) => ({ name: a.name.trim(), content: a.content, why: a.why }),
    lacking: (p) => (p.name && p.content.trim() ? null : 'Give name and content: a procedure with no name cannot be found, and one with no content is not a procedure.'),
    send: (proposals, p) => proposals.proposeSkill(p),
    words: (p) => ({ what: `the "${p.name}" skill`, approved: 'it is saved and this session restarts', after: 'after the restart, the conversation continues and the skill is in your system prompt', until: 'It has no effect until approved.' }),
  }),
]
