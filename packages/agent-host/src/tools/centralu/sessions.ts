import { z } from 'zod'
import { ToolName } from '@cc/protocol'
import { trimmed, trustedJsonText } from '../../json-value.js'
import type { HousekeepingRequest } from '../../sessions/housekeeping-flow.js'
import { call } from '../../call-shape.js'
import { sessionNamed, type ToolContext } from '../context.js'
import { label, shortId } from '../../session-ref.js'
import { answered, command } from './command.js'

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
      model: z.string().nullable().optional().describe("Model id, as agent_models lists them. If null, the tool's default."),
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
      if (!r.ok) return { text: `Could not change it: ${r.error}`, isError: true }
      const named = sessionNamed(ctx, args.sessionId)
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
    args: z.object({
      sessionId: SESSION_ID.optional(),
      tool: ToolName.optional().describe("The new session's tool. If omitted, the same tool."),
      mode: z.enum(['record', 'agent']).optional().describe('Where the note comes from. record (default) asks the session nothing.'),
      instructions: z.string().optional().describe('Extra words for the new session, read after the note.'),
      waitFor: z.string().optional().describe('The handle a "still running" answer gave: waits on that handoff.'),
    }),
    run: async (args, ctx) => {
      // Who may hand off what is HandoffFlow's (handoff-flow.ts)
      const sessionId = args.sessionId?.trim() ?? ''
      const waitFor = trimmed(args.waitFor)
      if (!sessionId && !waitFor) return { text: `Give sessionId: the session to hand off, as ${call('sessions', 'find')} gives it.`, isError: true }
      if (!ctx.ops.handoffSession) return { text: 'This session cannot hand sessions off.', isError: true }
      const { tool, mode } = args
      const instructions = args.instructions?.trim() ? args.instructions : undefined
      const r = await ctx.ops.handoffSession(waitFor ? { waitFor } : { sessionId, ...(tool ? { tool } : {}), ...(mode ? { mode } : {}), ...(instructions ? { instructions } : {}) }, ctx.signal)
      if (!r.ok) return { text: r.error, isError: true }
      if (r.state === 'writing') {
        return {
          text:
            `The handoff of ${label({ id: r.sessionId, name: r.sessionName })} is still running (its note is being written). ` +
            `Call ${call('centralu', 'handoff_session', { waitFor: r.handle })} to keep waiting; the new session starts when the note is written, whether or not you wait.`,
        }
      }
      return {
        text:
          `Handed off ${label({ id: r.from, name: r.sessionName })} to a fresh ${r.tool} session ${shortId(r.sessionId)} of the same name, ` +
          `starting from a note ${r.mode === 'record' ? 'built from the record' : 'the session wrote'} (${trustedJsonText(r.path)}). ` +
          "The sessions the original started are now the new session's children, and the apps it reached go with it (one it was allowed only once does not: the note says so). The original stays; archiving it is the person's call.",
      }
    },
  }),
]
