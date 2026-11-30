import { z } from 'zod'
import { AgentDifficulty, PermissionPreset, ToolName } from '@cc/protocol'
import type { IfBusy } from '../adapters/contract.js'
import { APP_GUIDE_TOPICS } from './app-guide.js'

/** read_session's `tools` (#1480): three words, and the `true`/`false` it was before, which stay since the server strips what a schema does not list */
const READ_TOOLS = z.union([z.enum(['none', 'titles', 'full']), z.boolean()])
/** A fork instead of mail for a session that cannot take a send now: the contract's IfBusy, as the one schema every tool takes */
const IF_BUSY = z.enum(['fork', 'fork_read'] as const satisfies readonly IfBusy[])
// …and every one of them: a value the contract adds and this schema lacks would be refused before the manager saw it
const _ifBusyComplete: IfBusy extends z.infer<typeof IF_BUSY> ? true : never = true

/** What agent_session answers a `send`, which #1948 folded into mail (owner 2026-11-12): in no seat's call form, as the Assistant reads it too (centralu_run) */
const SEND_IS_MAIL = 'agent_session has no "send": more work for a session you started is a mail send to its id'

/** update_centralu's actions: one enum for the Assistant's definition and the reader's */
const UPDATE_ACTION = z.enum(['check', 'install', 'apply'])

/**
 * The **single definition** of the Centralu tools.
 *
 * The path for attaching tools differs by adapter:
 *   Claude — an in-process MCP (no separate process)
 *   Codex  — comes back to the host through a stdio bridge (HTTP did not work out, measured)
 *
 * Even with two paths, **there must be one tool.** If each path defines its own, the name or
 * description drifts apart and the same app ends up with tools that behave differently. It is
 * decided once here and both sides pull it from here.
 */

export const CENTRALU_TOOLS = [
  {
    name: 'update_centralu',
    description:
      'Checks for or installs a Centralu update, or applies the installed one (the window relaunches and the agent host restarts; running turns, yours too, go on once it is back). Never changes the person\'s automatic-update setting.',
    schema: z.object({ action: UPDATE_ACTION }),
  },
  {
    /*
     * #676: a card raised in a session this seat has work open in (send_to_session with reportBack) comes to this
     * seat too; read_session shows it, and this answers it. The directing seats' form of agent_session's "answer",
     * which an ordinary session has. Rare for the Assistant (RARE_COMMANDS): the notice of a card names the call.
     */
    name: 'answer_question',
    description: 'Answers a card a session raised in work you gave it (read_session shows it). One line per question; allow/deny for an approval.',
    schema: z.object({ sessionId: z.string(), card: z.string().optional(), text: z.string() }),
  },
  {
    name: 'update_session_settings',
    description:
      "Changes a session's model, reasoning effort, or response length (#30). Permission (approval) settings are not here — only the person changes those. A working session is refused (applying the change needs a restart, which would kill the turn in progress).",
    schema: z.object({
      sessionId: z.string().describe('The session id from list_sessions.'),
      model: z.string().nullable().optional().describe("Model id. If null, the tool's default."),
      effort: z.string().nullable().optional().describe('Reasoning effort. If null, the default.'),
      verbosity: z.string().nullable().optional().describe('Response length (Codex only). If null, the default.'),
    }),
  },
  {
    /*
     * Replaced propose_project (#515), which only lit up the sidebar's Add project button: asked for a project, the
     * assistant now makes it, behind a card the person approves. One tool for one intent, so the model is not
     * choosing between pointing and doing, and the set does not grow. A folder that already exists is add_project's
     * (#1220), a rare command. Kept short: it rides in every Assistant request (RESIDENT_BUDGET_CHARS).
     */
    name: 'create_project',
    description:
      "Makes a new project: an empty folder, or a clone of git, in ~/Centralu or in parent. The person approves a clone, or any folder in parent, on a card first; " +
      'the call waits for the answer.',
    schema: z.object({
      name: z.string().optional().describe("Folder and project name; with git, the repository's if omitted."),
      parent: z.string().optional().describe('Full path of the folder to make it in.'),
      git: z.string().optional().describe('Repository to clone: https, ssh or user@host:path.'),
      branch: z.string().optional(),
      // A linked machine (#82 phase 4), by the name list_sessions shows after "on"
      machine: z.string().optional().describe('A linked machine to make it on; this computer if omitted.'),
    }),
  },
  {
    /*
     * #1220: the person linked a laptop and asked for two folders on it as projects, which create_project could not do.
     * A rare command (RARE_COMMANDS), not a resident tool (#1205). The card shows what the folder's machine found there.
     */
    name: 'add_project',
    description:
      'Adds a folder that already exists, on this computer or a linked machine, as a project. The person approves it on a card ' +
      'showing the machine, the full path and whether it is a git repository; the call waits for the answer. A missing path, a file ' +
      'or a folder that is already a project is refused first.',
    schema: z.object({
      path: z.string().describe("The folder's full path on that machine; ~ is that machine's home."),
      machine: z.string().optional().describe('A linked machine, by the name list_machines gives; this computer if omitted.'),
    }),
  },
  {
    // #1220: what to pass as `machine`. Reading only, no card
    name: 'list_machines',
    description: 'Lists the linked machines: name, status, OS and shell, and whether each reconnects by itself (Auto reconnect).',
    schema: z.object({}),
  },
  /*
   * #1219: the linked machines, as the Machines screen manages them. Rare commands (RARE_COMMANDS). A change to a
   * machine or to this computer's reach waits for the person's card; reconnecting and Auto reconnect do not, except
   * that starting Centralu where it is stopped does (#1143), and so does undoing what the person chose (#1341):
   * reconnecting a machine they disconnected or turned Auto reconnect off for, and turning Auto reconnect back on.
   */
  {
    name: 'add_machine',
    description:
      'Links another computer this one reaches over ssh. It is probed first (one ssh, nothing changed there); the person approves a card ' +
      'naming the target, what runs there and what linking does. Nothing is installed.',
    schema: z.object({
      sshTarget: z.string().describe("A host alias from this computer's ~/.ssh/config, or user@host."),
      name: z.string().optional().describe('What to call it; the host name if omitted.'),
      wslDistro: z.string().optional().describe('On a Windows machine, a WSL distro to link instead of Windows itself.'),
    }),
  },
  {
    name: 'install_machine',
    description:
      "Installs this computer's Centralu version on a linked machine, or updates it (stopping and restarting the Centralu there). The person approves a card first.",
    schema: z.object({
      machine: z.string().describe('The machine, by the name list_machines gives.'),
      action: z.enum(['install', 'update']).optional().describe('install (the default) or update.'),
    }),
  },
  {
    name: 'remove_machine',
    description: "Unlinks a machine after the person's card: its sessions and projects leave this computer's lists. Nothing on the machine changes.",
    schema: z.object({ machine: z.string().describe('The machine, by the name list_machines gives.') }),
  },
  {
    name: 'reconnect_machine',
    description:
      'Tries the link to a machine again now. No card for a machine that is away on its own with Auto reconnect on. The person approves a card to start Centralu on a machine where it is stopped, and to connect a machine they disconnected or turned Auto reconnect off for.',
    schema: z.object({ machine: z.string().describe('The machine, by the name list_machines gives.') }),
  },
  {
    name: 'set_machine_auto_reconnect',
    description:
      "Turns a machine's Auto reconnect on or off. On: this computer connects when it starts and again after every drop. Off: it tries once at start, then only when the person presses Connect; nothing here connects it for you. Turning it off needs no card; turning it back on does, since the person turned it off.",
    schema: z.object({ machine: z.string().describe('The machine, by the name list_machines gives.'), on: z.boolean() }),
  },
  {
    name: 'set_machine_autostart',
    description: 'Turns on or off a machine starting Centralu when it boots. The person approves a card first.',
    schema: z.object({ machine: z.string().describe('The machine, by the name list_machines gives.'), on: z.boolean() }),
  },
  /*
   * #1219, the machine calls left: disconnect acts at once; rolling back, uninstalling and accepting differing versions
   * wait for the person's card; the last two only read.
   */
  {
    name: 'disconnect_machine',
    description: 'Closes the link to a machine and tries none until the person connects it again. Acts at once; the machine and its sessions stay listed.',
    schema: z.object({ machine: z.string().describe('The machine, by the name list_machines gives.') }),
  },
  {
    name: 'rollback_machine',
    description: 'Puts the machine back on the Centralu version installed there before the last update, one step. The person approves a card first.',
    schema: z.object({ machine: z.string().describe('The machine, by the name list_machines gives.') }),
  },
  {
    name: 'uninstall_machine',
    description: 'Stops Centralu on a machine and removes what this computer installed there; its data stays and it stays linked. The person approves a card first.',
    schema: z.object({ machine: z.string().describe('The machine, by the name list_machines gives.') }),
  },
  {
    name: 'machine_activity',
    description: 'Says what an update or a restart would stop on a machine: sessions working, approvals waiting, background work, terminals. Reads only.',
    schema: z.object({ machine: z.string().describe('The machine, by the name list_machines gives.') }),
  },
  {
    name: 'list_ssh_hosts',
    description: "Lists the hosts of this computer's ssh config, with the machines already linked through each; add_machine takes an alias. Reads only.",
    schema: z.object({}),
  },
  /*
   * #1219: the preferences. Rare commands (RARE_COMMANDS), through the window's own calls. Only the
   * reversible settings the window offers have a field; trust, approval rules and what widens agents' reach have none.
   */
  {
    name: 'get_preferences',
    description: "Reads the person's settings: theme and the themes to choose from (theme files with their problems), text size, fonts, line height, the notification switches, idle sleep, automatic updates, the models for started agents.",
    schema: z.object({ themeFile: z.string().optional().describe('A theme file id: shows that file in full (its tokens and problems), to edit it with set_preferences themeFile.') }).strict(),
  },
  {
    name: 'set_preferences',
    description:
      'Changes settings the window offers, as it does; give only what changes (get_preferences shows the values and the choices). ' +
      'Turning on autoUpdate, or turning off the approval notification (or the sound while it notifies), asks the person first; the rest act at once.',
    schema: z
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
          .describe('The model (and effort) start_agent runs when a caller names a difficulty, per tool then light, standard or heavy; null clears one. The rest stay.'),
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
            nudge: z.boolean().optional().describe('Whether Centralu quietly tells a session to call compact_self as its context grows (default on).'),
            nudgeFirst: z.number().optional().describe('Share of the window for the first notice, 0.1 to 0.9 (default 0.45).'),
            nudgeSecond: z.number().nullable().optional().describe('Share for the second notice, 0.15 to 0.9 and 5+ points below share; null for the default, 10 points below share.'),
          })
          .strict()
          .optional()
          .describe('When agents compact by themselves.'),
      })
      .strict(),
  },
  {
    name: 'apply_agent_versions',
    description: 'Restarts the idle sessions that run an older agent CLI than the one installed, on the installed one. A session that is busy, or said something within the last minute, is left as it is. Acts at once.',
    schema: z.object({}),
  },
  /*
   * #1219: the session archive. Rare commands. Listing, restoring and moving subagent steps there act at once; deleting for good
   * waits for the person's card naming what goes.
   */
  {
    name: 'list_archive',
    description: 'Lists the session archive: archived sessions, kept app runs, archived subagent steps, and sessions whose subagent steps could be archived.',
    schema: z.object({}),
  },
  {
    name: 'restore_archived',
    description: 'Brings a session back from the session archive, or (what "steps") puts its archived subagent steps back under their cards. No card.',
    schema: z.object({ sessionId: z.string().describe('The id list_archive gives.'), what: z.enum(['session', 'steps']).optional() }),
  },
  {
    name: 'archive_subagent_steps',
    description: "Archives a live session's subagent steps (its conversation stays); restore_archived brings them back. No card.",
    schema: z.object({ sessionId: z.string().describe('The id list_archive gives.') }),
  },
  {
    name: 'delete_session',
    description:
      "Archives a session, as the window's delete does; restore_archived brings it back. Its worktree and the tool's own conversation file stay. For sessions that are not yours: a child you started is deleted with agent_session. The person approves a card first when moving it drops something restoring does not bring back (a caller waiting for its report, reports it owes, unfinished mail threads it is assigned or owns), and always under the safe preset; an idle session nobody waits on is moved with no card, so tell the person what you archived. Refused while the session is working, waiting on the person or has a background job running.",
    schema: z.object({ sessionId: z.string().describe('The id list_sessions gives.') }),
  },
  {
    name: 'delete_archived',
    description: 'Deletes one archived session, or (what "steps") its archived subagent steps, for good. The person approves a card naming what goes first.',
    schema: z.object({ sessionId: z.string().describe('The id list_archive gives.'), what: z.enum(['session', 'steps']).optional() }),
  },
  {
    name: 'delete_all_archived',
    description: 'Deletes everything listed in the session archive for good, kept app runs included. The person approves a card naming what goes first.',
    schema: z.object({}),
  },
  /*
   * #1219, third slice: trust. Rare commands. Listing acts at once; trusting and taking trust away wait for the
   * person's card (untrusting drops the project's own deny rules and hooks).
   */
  {
    name: 'list_projects',
    description: 'Lists the projects with their id, folder, machine and whether each is trusted.',
    schema: z.object({}),
  },
  {
    name: 'set_project_trust',
    description: "Trusts a project (its apps run, its settings apply) or takes trust away. Either waits for the person's card.",
    schema: z.object({ project: z.string().describe('Its name or id, from list_projects.'), trusted: z.boolean() }).strict(),
  },
  {
    name: 'list_approval_rules',
    description: 'Lists the approval rules: the standing "always allow" answers the person gave on cards, with what each allows and where.',
    schema: z.object({ project: z.string().optional().describe('Only this project\'s rules: its name or id.') }).strict(),
  },
  {
    name: 'remove_approval_rule',
    description: 'Removes an approval rule, so that action asks again. Acts at once. No command adds a rule: only the person\'s "always" on a card does.',
    schema: z.object({ id: z.number().int().describe('The id list_approval_rules gives.') }).strict(),
  },
  {
    name: 'list_app_grants',
    description: "Lists apps with their trust, sharing and the person's remembered answers to what each asked for, and the consents of one project reaching another.",
    schema: z.object({ app: z.string().optional().describe('Only this app: its id or name.'), project: z.string().optional().describe('Only this project\'s apps, or where app is.') }).strict(),
  },
  {
    name: 'forget_app_answer',
    description: "Forgets an app grant, the person's answer to one thing an app asked for: an allow at once, a deny once the person agrees.",
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional(), capability: z.string().describe('As list_app_grants names it.') }).strict(),
  },
  {
    name: 'revoke_project_consent',
    description: 'Revokes a grant of one project reaching another (a remembered consent), so the next reach asks again. Acts at once.',
    schema: z.object({ from: z.string().describe('Project name or id.'), to: z.string().describe('Project name or id.'), kind: z.enum(['delegate', 'apps', 'agents']) }).strict(),
  },
  {
    name: 'share_app',
    description: "Grants a project's inner app to the other projects (shares it), or stops. Sharing waits for the person's card; stopping acts at once.",
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional(), shared: z.boolean() }).strict(),
  },
  /*
   * #1219, fourth slice: app upkeep. Rare commands. Reads and what undoes itself act at once; removing an app waits for
   * the person's card (its folder moves to app-trash/).
   */
  /*
   * #1219, fourth slice: housekeeping and reads. Rare commands; none asks. Stopping a session's background task, marking
   * it read and reordering the sidebar are the person's (docs/agent-host/assistant/window-parity.md "The inventory behind #1219").
   */
  {
    name: 'rename_session',
    description: "Renames a worker session, as the window's rename does; renaming it back sets the old name. Acts at once.",
    schema: z.object({ sessionId: z.string().describe('The id list_sessions gives.'), name: z.string().describe('The new name, one line.') }).strict(),
  },
  {
    name: 'clear_background_tasks',
    description: "Takes the ended background jobs off a session's list. Jobs still running stay. Acts at once.",
    schema: z.object({ sessionId: z.string().describe('The id list_sessions gives.') }).strict(),
  },
  {
    name: 'agent_status',
    description: 'Says which agent CLIs are installed and logged in on this computer, with their plan and limits. Reads only.',
    schema: z.object({ tool: z.string().optional().describe('Only this tool, as it is named here.') }).strict(),
  },
  {
    name: 'agent_models',
    description: "Lists the models an agent CLI offers, with the efforts each takes (the ids create_session and update_session_settings accept). Reads only.",
    schema: z.object({ tool: z.string().describe('The tool, as agent_status names it.') }).strict(),
  },
  {
    name: 'project_git_status',
    description: "Says a project's branch, how many files changed and its origin. Reads only.",
    schema: z.object({ project: z.string().describe('Its name or id, from list_projects.') }).strict(),
  },
  {
    name: 'search_project_files',
    description: "Finds files of a project by part of their name, as the composer's @ does. Reads only.",
    schema: z.object({ project: z.string().describe('Its name or id, from list_projects.'), query: z.string(), limit: z.number().int().optional().describe('1 to 50; 20 by default.') }).strict(),
  },
  {
    name: 'list_app_versions',
    description: "Lists an app's kept versions (a user-folder app's snapshots, or a project app's recent commits, which are git's).",
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional() }).strict(),
  },
  {
    name: 'restore_app_version',
    description: "Restores a user-folder app to a kept version; the code it replaces is kept as a version first, so it can be undone. Acts at once.",
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional(), id: z.string().describe('The id list_app_versions gives.') }).strict(),
  },
  {
    name: 'restart_app',
    description: 'Stops an app (a call in progress ends) and clears its failures; it starts again the first time something calls it. Acts at once.',
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional() }).strict(),
  },
  {
    name: 'check_app',
    description: "Restarts an app on its files and reports the problems with its manifest, tools and screens, as the building session's check does.",
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional() }).strict(),
  },
  {
    name: 'list_app_runs',
    description: "Lists an app's recent runs: tool calls to it and what it asked of Centralu, with status, caller and how it was called.",
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional(), limit: z.number().int().optional().describe('1 to 100; 20 by default.') }).strict(),
  },
  {
    name: 'list_app_errors',
    description: "Lists an app's recent errors since the host started, with the last lines of its standard error (the app's own words, quoted as data).",
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional() }).strict(),
  },
  {
    name: 'app_usage',
    description: 'Says how much agent use an app requested over the last day and the last 30 days.',
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional() }).strict(),
  },
  {
    name: 'remove_app',
    description: "Removes a user-folder app: its folder moves to app-trash/ and it is detached from every session. The person approves a card first. A project app is withdrawn through git.",
    schema: z.object({ app: z.string().describe('Its id or name.'), project: z.string().optional() }).strict(),
  },
  {
    name: 'set_agent_limits',
    description: "Changes the limits on agents: running agents per project, levels of sessions that may start agents. Waits for the person's card.",
    schema: z
      .object({
        agentCeiling: z.union([z.number().int().min(0), z.literal('preset')]).optional().describe('0 is unlimited; "preset" uses the preset\'s own.'),
        agentDepth: z.number().int().optional().describe('1 to 3.'),
      })
      .strict(),
  },
  {
    /*
     * #694. A rare command (RARE_COMMANDS): asked for a few times in a seat's life, so it costs its line in
     * centralu_commands, not a definition in every request. Who may hand off what is HandoffFlow's (handoff-flow.ts).
     */
    name: 'handoff_session',
    description:
      'Hands a session off to a fresh one that starts from a note: built from its stored conversation by default, or written by the session (mode "agent"). ' +
      'Its children move to the new session and its attached apps are copied to it (one it was allowed only once is not); the original stays. Refused while it is mid-turn; asks the person unless you are auto or the session runs under a preset no higher than yours.',
    schema: z.object({
      sessionId: z.string().optional().describe('The session id from list_sessions.'),
      tool: ToolName.optional().describe("The new session's tool. If omitted, the same tool."),
      mode: z.enum(['record', 'agent']).optional().describe('Where the note comes from. record (default) asks the session nothing.'),
      instructions: z.string().optional().describe('Extra words for the new session, read after the note.'),
      waitFor: z.string().optional().describe('The handle a "still running" answer gave: waits on that handoff.'),
    }),
  },
  {
    /*
     * Usage over time (docs/agent-host/usage.md "Usage over time"). A rare command (RARE_COMMANDS): asked when work is paced against a
     * limit or a change is weighed, so it costs its line in centralu_commands, not a definition in every request.
     */
    name: 'usage_history',
    description: 'Tokens and cache hit rate per session, project, model or tool over the last days, and where the limit windows stood. Counts only, on this computer.',
    schema: z.object({
      days: z.number().optional().describe('How many days back (7 by default, 90 at most).'),
      by: z.enum(['session', 'project', 'model', 'tool']).optional().describe('What to group by (session by default).'),
    }),
  },
  {
    name: 'propose_skill',
    description:
      '**Proposes** a reusable working procedure (a skill) to the person (#71) — when you keep getting the same request, or discover a way of working unique to this user. ' +
      "This tool saves nothing (the propose rule). If the person approves, the skill is saved to the app's database and " +
      'this session restarts; from then on it is always carried in the role prompt. A hook (automatic execution on an event) is not a skill — do not propose one.',
    schema: z.object({
      name: z.string().describe('Skill name (for example, weekly-report). Alphanumeric characters, hyphens, and underscores, 32 characters or fewer.'),
      content: z.string().describe('The body of the procedure (2,000 characters or fewer). When to use it, plus the steps. Keep only the essentials — it is always carried in the system prompt.'),
      why: z.string().optional().describe('A short note on why it is needed — the basis on which the person judges whether to approve it.'),
    }),
  },
  {
    name: 'propose_mcp_server',
    description:
      '**Proposes** installing an MCP server to the person — when a capability like browser automation (Playwright) is needed. ' +
      'This tool installs nothing (the propose rule). If the person approves, that server becomes a user-folder app and ' +
      'this session restarts — after the restart, the app tool reaches its tools.',
    schema: z.object({
      /*
       * The character rule is only written down here for reference — the decision is made in the
       * one place, mcpServerNameError (#93). Pinning a regex into the schema too would create two
       * copies of the rule, and whichever one is looser becomes the hole.
       */
      name: z.string().describe('Server name (for example, playwright) — lowercase letters, digits, and hyphens, 32 characters or fewer. Becomes the tool prefix.'),
      command: z.string().describe('The command to run (for example, npx).'),
      args: z.array(z.string()).default([]).describe('Command arguments (for example, ["-y", "@playwright/mcp@latest"]).'),
      why: z.string().optional().describe('A short note on what it is needed for — the basis on which the person judges whether to approve it.'),
    }),
  },
  {
    name: 'create_app',
    description:
      'Creates a new app (a Centralu app) from a template (M4) — use it when the person says "make me a tool/screen that does…". An app is a small MCP server that ' +
      'the person clicks as a screen and an agent calls as the same tools, as functions. If project is given, it is created inside that project ' +
      '(`.centralu/apps/<id>/`, committed to the repository and shared with the team); if not, it becomes a new project of its own, a folder <parent>/<id> ' +
      '(~/Centralu unless parent is given, which the person allows on a card first) whose root is the app. It can only be created in a trusted project, and an id that already exists is ' +
      "not overwritten. Deleting it is the person's job.",
    schema: z.object({
      /*
       * The character rule is only written down here for reference — the decision is made in the
       * one place, the runtime's door (`createApp`) (#93).
       */
      id: z.string().describe('App id (for example, resource-search) — lowercase letters, digits, and hyphens, 32 characters or fewer, and must not start with "centralu" or "app-". Becomes the folder name and the name the app tool calls it by.'),
      name: z.string().describe('The name shown to the person (for example, Resource Search).'),
      project: z.string().optional().describe('Project name or id. If omitted, a new project that is the app.'),
      parent: z.string().optional().describe('Without project: the full path of the folder its folder goes in. ~/Centralu if omitted.'),
      description: z.string().optional().describe('One line on what the app does.'),
      tool: ToolName.optional().describe("The tool for the building session. If omitted, the project's default tool."),
    }),
  },
] as const

export type CentraluToolName = (typeof CENTRALU_TOOLS)[number]['name']

/** Each command's arguments by its name: what a run is checked against, strictly */
export const COMMAND_ARGS = Object.fromEntries(CENTRALU_TOOLS.map((d) => [d.name, d.schema])) as { [T in (typeof CENTRALU_TOOLS)[number] as T['name']]: T['schema'] }
