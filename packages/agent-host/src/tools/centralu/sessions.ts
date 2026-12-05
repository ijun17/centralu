import { z } from 'zod'
import { shown } from '../../place-labels.js'
import { ToolName } from '@cc/protocol'
import { trustedJsonText } from '../../json-value.js'
import type { HousekeepingRequest, HousekeepingTexts } from '../../sessions/housekeeping-flow.js'
import { plural } from '../../tool-answers.js'
import { call } from '../../call-shape.js'
import { sessionNamed, type ToolContext } from '../context.js'
import { label, shortId } from '../../session-ref.js'
import { answered, command } from './command.js'
import { acrossRefused } from '../remote-texts.js'
import type { HandoffRefused } from '../../adapters/contract.js'
import { cardWithdrawn } from '../../tool-answers.js'
import { durationText } from '../../timing.js'

const FROM_RECORD = 'Hand it off from the record (mode "record").'

/** Why a handoff was refused (sessions/handoff-flow.ts passes the fact) */
function handoffRefusal(r: HandoffRefused): string {
  switch (r.why) {
    case 'self':
      return 'An Assistant does not hand itself off; the person does that.'
    case 'remote':
      return 'That session runs on a linked machine; hand it off there.'
    case 'unknown':
      return `No such session: ${r.id}${r.hint ? `.${r.hint}` : ''}`
    case 'withdrawn':
      return cardWithdrawn('nothing was handed off')
    case 'leftAuto':
      return 'This session left the auto preset while the handoff was being checked; call again to be asked.'
    case 'running':
      return `${trustedJsonText(r.name)} is already being handed off.`
    case 'notOrdinary':
      return `${trustedJsonText(r.name)} is not a project's ordinary session (an app's builder and its agents are not), so it cannot be handed off.`
    case 'worktree':
      return `${trustedJsonText(r.name)} works in a worktree, and worktree sessions cannot hand off yet: merge or delete it first.`
    case 'background':
      return `${trustedJsonText(r.name)} has background work still running, so nothing was handed off. Wait for it to end, or ask the person to stop it.`
    case 'midTurn':
      return `${trustedJsonText(r.name)} is mid-turn (${r.busy === 'question' ? 'waiting on a question' : r.busy === 'approval' ? 'waiting for an approval' : r.busy}), so nothing was handed off. Wait for the turn to end (${call('sessions', 'read', { sessionId: shortId(r.sessionId) })} shows it), or ask the person.`
    case 'errorState':
      return `${trustedJsonText(r.name)} is in an error state and cannot write a note. ${FROM_RECORD}`
    case 'denied':
      return `The person did not allow handing off ${trustedJsonText(r.name)}. Do not ask again unless they tell you to.`
    case 'gone':
      return `${trustedJsonText(r.name)} is gone.`
    case 'disappeared':
      return `${trustedJsonText(r.name)} disappeared while writing its note; nothing was handed off.`
    case 'noNote':
      return `${trustedJsonText(r.name)} ended its turn without a note; nothing was handed off. ${FROM_RECORD}`
    case 'presetChanged':
      return `The preset of ${trustedJsonText(r.name)} or of the Assistant changed before the successor started; nothing was handed off. Call again to be asked.`
    case 'askFailed':
      return `Could not ask ${trustedJsonText(r.name)} for its note: ${r.error}`
    case 'noteFailed':
      return `${trustedJsonText(r.name)} did not write its note: ${r.error}; nothing was handed off. ${FROM_RECORD}`
    case 'noteTimeout':
      return `${trustedJsonText(r.name)} wrote no note in ${durationText(r.ms)}; nothing was handed off.`
    case 'failed':
      return `Nothing was handed off: ${r.error}`
  }
}

/*
 * Sessions as only the Assistant changes them: their settings, names and background lists, and handing one off. The
 * runner has already read `sessionId` as every tool reads a session's id, so these get its whole id.
 */

const SESSION_ID = z.string().describe(`The session's id, as ${call('sessions', 'find')} gives it.`)

const housekeeping = (req: HousekeepingRequest, ctx: ToolContext) => answered(ctx.ops.housekeeping?.(req, ctx.signal), 'This session cannot do this housekeeping.')

export const SESSIONS = [
  command('sessions', {
    name: 'update_session_settings',
    about:
      "Changes a session's model, reasoning effort, or response length. Permission (approval) settings are not here: only the person changes those. A working session's change applies once its turn ends.",
    args: z.object({
      sessionId: SESSION_ID,
      model: z.string().nullable().optional().describe(`Model id, as ${call('centralu', 'agent_models')} lists them. If null, the tool's default.`),
      effort: z.string().nullable().optional().describe('Reasoning effort. If null, the default.'),
      verbosity: z.string().nullable().optional().describe('Response length (Codex only). If null, the default.'),
    }),
    run: async (args, ctx) => {
      const r = await ctx.ops.updateSessionSettings(args.sessionId, {
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.effort !== undefined ? { effort: args.effort } : {}),
        ...(args.verbosity !== undefined ? { verbosity: args.verbosity } : {}),
      })
      // A change never cuts off the running turn (#164), and never goes without a trace on screen (#30)
      const named = sessionNamed(ctx, args.sessionId)
      if (!r.ok) return { text: `Could not change it: ${r.said ? acrossRefused(r.said, named.ok ? label(named.session) : shortId(args.sessionId)) : r.error}`, isError: true }
      return { text: `Changed: ${named.ok ? label(named.session) : shortId(args.sessionId)}${r.deferred ? ', from when the turn now running ends' : ''}. The person's window shows it too.` }
    },
  }),
  command('sessions', {
    name: 'rename_session',
    about: "Renames a session, as the window's rename does; renaming it back sets the old name. Acts at once.",
    args: z.object({ sessionId: SESSION_ID, name: z.string().describe('The new name, one line.') }),
    run: ({ sessionId, name }, ctx) => housekeeping({ action: 'rename_session', sessionId, name }, ctx),
  }),
  command('sessions', {
    name: 'star',
    about: "Marks a session with the person's star, as the window's Star does: it stays on top of its project's list, and no session archives it until it is unstarred. Acts at once.",
    args: z.object({ sessionId: SESSION_ID }),
    run: ({ sessionId }, ctx) => housekeeping({ action: 'star_session', sessionId, starred: true }, ctx),
  }),
  command('sessions', {
    name: 'unstar',
    about: 'Takes the star off a session, so it can be archived. Acts at once.',
    args: z.object({ sessionId: SESSION_ID }),
    run: ({ sessionId }, ctx) => housekeeping({ action: 'star_session', sessionId, starred: false }, ctx),
  }),
  command('sessions', {
    name: 'clear_background_tasks',
    about: "Takes the ended background jobs off a session's list. Jobs still running stay. Acts at once.",
    args: z.object({ sessionId: SESSION_ID }),
    run: ({ sessionId }, ctx) => housekeeping({ action: 'clear_background_tasks', sessionId }, ctx),
  }),
  command('sessions', {
    name: 'handoff_session',
    about:
      'Hands a session off to a fresh one that starts from a note: built from its stored conversation by default, or written by the session (mode "agent"). ' +
      'Its children move under the new session and the apps it reached go with it (one it was allowed only once does not); the original stays. Refused while it is mid-turn; asks the person unless you are auto or the session runs under a preset no higher than yours.',
    asks: (a) => `to hand off ${trustedJsonText(a.sessionId)}`,
    args: z.object({
      sessionId: SESSION_ID,
      tool: ToolName.optional().describe("The new session's tool. If omitted, the same tool."),
      mode: z.enum(['record', 'agent']).optional().describe('Where the note comes from. record (default) asks the session nothing.'),
      instructions: z.string().optional().describe('Extra words for the new session, read after the note.'),
    }),
    run: async (args, ctx) => {
      // Who may hand off what is HandoffFlow's (handoff-flow.ts)
      if (!ctx.ops.handoffSession) return { text: 'This session cannot hand sessions off.', isError: true }
      const { tool, mode } = args
      const instructions = args.instructions?.trim() ? args.instructions : undefined
      const r = await ctx.ops.handoffSession({ sessionId: args.sessionId, ...(tool ? { tool } : {}), ...(mode ? { mode } : {}), ...(instructions ? { instructions } : {}) }, ctx.signal)
      if (!r.ok) return { text: handoffRefusal(r.refused), isError: true }
      if (r.state === 'writing') {
        return {
          text:
            `The handoff of ${label({ id: r.sessionId, name: r.sessionName })} is still running (its note is being written). ` +
            `The new session starts when the note is written; ${call('sessions', 'find', { words: r.sessionName })} shows it then.`,
        }
      }
      return {
        text:
          `Handed off ${label({ id: r.from, name: r.sessionName })} to a fresh ${r.tool} session ${shortId(r.sessionId)} of the same name, ` +
          `starting from a note ${r.mode === 'record' ? 'built from the record' : 'the session wrote'} (${trustedJsonText(r.path)}). ` +
          "The sessions the original started are now the new session's children, and the apps it reached go with it (one it was allowed only once does not: the note says so). The original stays.",
      }
    },
  }),
]

/** The housekeeping answers of the sessions area (rename, star, ended tasks) and of a session the command names */
export const SESSION_HOUSEKEEPING_TEXTS = {
  noWindow: 'This host has no window calls to make.',
  askingSelf: 'This session is the one asking; it does not change itself.',
  notListed: (id) => `No session ${shortId(id)} is listed; ${call('sessions', 'find')} shows them.`,
  unreachable: (row) => `${label(row)} is on a machine that cannot be reached just now; try again when it answers.`,
  nameMissing: 'Give name: the new name of the session.',
  nameHidden: 'name has a control or formatting character in it; give it as plain text.',
  nameCentralu: 'name begins with [Centralu], which is how the host marks its own notices; give the session another name.',
  nameTooLong: (max) => `name is longer than ${max} characters; the sidebar shows one line.`,
  alreadyNamed: (row) => `${label(row)} already has that name; nothing changed.`,
  renamed: (row, name) => `Renamed ${label(row)} to ${shown(name)}. Renaming it back sets the old name.`,
  assistantNotStarred: 'The Assistant is never starred; nothing changed.',
  alreadyStarred: (row, starred) => `${label(row)} is already ${starred ? 'starred' : 'not starred'}; nothing changed.`,
  starred: (row, starred) => (starred ? `Starred ${label(row)}: it stays on top of its project's list, and is not archived until it is unstarred.` : `Unstarred ${label(row)}: it can be archived now.`),
  noEndedTasks: (row) => `${label(row)} has no ended background task on its list; nothing changed.`,
  tasksCleared: (row, ended) => `Took ${plural(ended, 'ended background task')} off the list of ${label(row)}. Tasks still running stay; they are the tool's to end.`,
} satisfies Partial<HousekeepingTexts>
