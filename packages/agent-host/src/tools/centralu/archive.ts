import { z } from 'zod'
import { trustedJsonText } from '../../json-value.js'
import type { TrashedRun, TrashedSession, TrashedSubagentSteps } from '@cc/protocol'
import { bytesText } from '../../bytes-text.js'
import { goesWith, shown, where, type ArchiveTexts, type EmptyFailure, type TrashRequest } from '../../sessions/trash-flow.js'
import { cardWithdrawn, plural } from '../../sessions/tool-answers.js'
import { shortId } from '../../session-ref.js'
import { call, FILL } from '../../call-shape.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'

/*
 * The session archive (#1219). Listing, restoring and moving subagent steps there act at once; deleting for good waits
 * for the person's card naming what goes. The flow passes the facts; `ARCHIVE_TEXTS` words each answer.
 */

const ARCHIVED_ID = z.string().describe('The id list_archive gives.')
const WHAT = z.enum(['session', 'steps']).optional()

const flow = (req: TrashRequest, ctx: ToolContext) => answered(ctx.ops.trash?.(req, ctx.signal), 'This session cannot manage the session archive.')

export const ARCHIVE = [
  command('archive', {
    name: 'list_archive',
    about: 'Lists the session archive: archived sessions, kept app runs, archived subagent steps, and sessions whose subagent steps could be archived.',
    args: z.object({}),
    run: (_a, ctx) => flow({ action: 'list' }, ctx),
  }),
  command('archive', {
    name: 'restore_archived',
    about: 'Brings a session back from the session archive, or (what "steps") puts its archived subagent steps back under their cards. No card.',
    asks: (a) => `to restore ${trustedJsonText(a.sessionId)}`,
    args: z.object({ sessionId: ARCHIVED_ID, what: WHAT }),
    run: ({ sessionId, what }, ctx) => flow({ action: 'restore', sessionId: sessionId.trim(), what: what ?? 'session' }, ctx),
  }),
  command('archive', {
    name: 'archive_subagent_steps',
    about: "Archives a live session's subagent steps (its conversation stays); restore_archived brings them back. No card.",
    asks: (a) => `to archive the subagent steps of ${trustedJsonText(a.sessionId)}`,
    args: z.object({ sessionId: ARCHIVED_ID }),
    run: ({ sessionId }, ctx) => flow({ action: 'archive_steps', sessionId: sessionId.trim() }, ctx),
  }),
  command('archive', {
    name: 'delete_session',
    about:
      `Archives a session at once, with no card, as ${call('sessions', 'archive', { sessionId: FILL })} does; restore_archived brings it back. Its worktree and the tool's own conversation file stay. ` +
      'A starred session is refused until it is unstarred.',
    asks: (a) => `to delete ${trustedJsonText(a.sessionId)}`,
    args: z.object({ sessionId: z.string().describe(`The session's id, as ${call('sessions', 'find')} gives it.`) }),
    run: ({ sessionId }, ctx) => flow({ action: 'delete_session', sessionId: sessionId.trim() }, ctx),
  }),
  command('archive', {
    name: 'delete_archived',
    about: 'Deletes one archived session, or (what "steps") its archived subagent steps, for good. The person approves a card naming what goes first.',
    asks: (a) => `to delete ${trustedJsonText(a.sessionId)} from the archive`,
    args: z.object({ sessionId: ARCHIVED_ID, what: WHAT }),
    run: ({ sessionId, what }, ctx) => flow({ action: 'delete', sessionId: sessionId.trim(), what: what ?? 'session' }, ctx),
  }),
  command('archive', {
    name: 'delete_all_archived',
    about: 'Deletes everything listed in the session archive for good, kept app runs included. The person approves a card naming what goes first.',
    asks: () => 'to empty the archive',
    args: z.object({}),
    run: (_a, ctx) => flow({ action: 'empty' }, ctx),
  }),
]

/** How many rows of a list name their items; the rest are counted */
const ROWS = 25

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The first rows of a list, then how many more */
function rows<T>(items: readonly T[], line: (t: T) => string): string[] {
  return [...items.slice(0, ROWS).map(line), ...(items.length > ROWS ? [`- and ${items.length - ROWS} more`] : [])]
}

/** One archived session for list_archive */
function sessionLine(s: TrashedSession): string {
  const project = s.project ? `project ${shown(s.project.name)}${s.project.exists ? '' : ' (deleted: restoring registers its folder again)'}` : 'no project'
  const keeps = s.conversationFile === 'keep' ? '; its tool conversation file stays' : ''
  const goes = goesWith(s)
  return `- ${shown(s.name)} [${s.id}]${where(s)}: ${project}; archived ${day(s.deletedAt)}; ${plural(s.messages, 'message')}, ${bytesText(s.bytes)}${goes.length ? `; deleting for good also removes ${goes.join(' and ')}` : ''}${keeps}`
}

function stepsLine(t: TrashedSubagentSteps): string {
  return `- ${shown(t.name)} [${t.sessionId}]${where(t)}: ${plural(t.steps, 'step')} in ${plural(t.runs, 'run')}, ${bytesText(t.bytes)}, moved ${day(t.deletedAt)}`
}

function runLine(r: TrashedRun): string {
  return `- ${shown(r.sessionName)} of the app ${shown(r.app.name)}${where(r)}: ${plural(r.messages, 'message')}, ${bytesText(r.bytes)}, kept ${day(r.keptAt)}`
}

function failureText(f: EmptyFailure): string {
  if (f.what === 'runs') return `The app runs${f.machine ? ` on ${shown(f.machine)}` : ''}: ${f.error}`
  return f.what === 'session' ? `${shown(f.name)}: ${f.error}` : `The subagent steps of ${shown(f.name)}: ${f.error}`
}

/** The archive commands' answers (design §10), from the facts the flow passes (sessions/trash-flow.ts) */
export const ARCHIVE_TEXTS: ArchiveTexts = {
  noWindow: 'This host has no window calls to make.',
  listed: (trash, held) => {
    const out = [`The session archive: ${plural(trash.sessions.length, 'session')}, ${plural(trash.runs.length, 'app run')}, subagent steps of ${plural(trash.steps.length, 'session')}; ${bytesText(trash.bytes)} in all.`]
    if (trash.unreached.length) out.push(`Not listed: the session archive on ${trash.unreached.map((m) => shown(m.name)).join(', ')}, which could not be reached just now.`)
    if (trash.sessions.length) out.push('Sessions (restore_archived; delete_archived deletes one for good):', ...rows(trash.sessions, sessionLine))
    if (trash.runs.length) out.push('Kept app runs (only delete_all_archived deletes these):', ...rows(trash.runs, runLine))
    if (trash.steps.length) out.push('Subagent steps in the session archive (restore_archived what "steps"; delete_archived what "steps"):', ...rows(trash.steps, stepsLine))
    if (held?.sessions.length) {
      out.push(
        'Sessions holding subagent steps that archive_subagent_steps can move to the session archive:',
        ...rows(held.sessions, (h) => `- ${shown(h.name)} [${h.sessionId}]${where(h)}: ${plural(h.steps, 'step')} in ${plural(h.runs, 'run')}, ${bytesText(h.bytes)}`),
      )
    }
    if (!trash.sessions.length && !trash.runs.length && !trash.steps.length) out.push('The session archive is empty.')
    return out.join('\n')
  },
  stepsArchived: ({ sessionId, steps, bytes }) =>
    steps
      ? `Moved ${plural(steps, 'subagent step')} (${bytesText(bytes)}) of ${sessionId} to the session archive. Its conversation and launch cards stay; a subagent still running goes on writing its new steps under its card. restore_archived with what "steps" puts them back.`
      : `${sessionId} holds no subagent steps to move.`,
  archiveSelf: 'This session cannot archive itself.',
  notListed: (id) => `No session [${id}] is listed; ${call('sessions', 'find')} shows them. Nothing was archived.`,
  unreachable: (name) => `${shown(name)} is on a machine that cannot be reached just now; try again when it answers.`,
  cannotArchive: 'This host cannot archive a session from here.',
  starred: ({ name, id }) => `${shown(name)} is starred. To archive it, unstar it first: ${call('centralu', 'unstar', { sessionId: shortId(id) })}.`,
  archived: ({ name, id, machine, worktree }) =>
    `Moved ${shown(name)} [${id}]${machine ? ` on ${shown(machine)}` : ''} to the session archive. Nothing was destroyed: ${worktree ? 'its worktree stays, ' : ''}the tool's own conversation file stays, ` +
    "and restore_archived brings it back; delete_archived deletes it for good, after the person's card.",
  stepsRestored: (id) => `Put the archived subagent steps of ${id} back under their launch cards.`,
  notToRestore: (id) => `${id} is not in the session archive; list_archive shows what is. Nothing was restored.`,
  restored: ({ name, id, project }) => `Restored ${shown(name)} [${id}] from the session archive.${project !== null ? ` Its project ${shown(project)} had been deleted; its folder is registered again.` : ''}`,
  noStepsToDelete: (id) => `${id} has no subagent steps in the session archive; list_archive shows what is there. Nothing was deleted.`,
  stepsDeleted: (name) => `Deleted the archived subagent steps of ${shown(name)} for good.`,
  notToDelete: (id) => `${id} is not in the session archive (only a session in the session archive can be deleted for good); list_archive shows what is. Nothing was deleted.`,
  goneWhileCard: (name) => `${shown(name)} is no longer in the session archive (restored or deleted while the card stood), so nothing was deleted.`,
  changedWhileCard: (name) => `${shown(name)} was restored and deleted again while the card stood, so it is not what the card named and nothing was deleted; list_archive shows it as it is now.`,
  deleted: ({ name, id }) => `Deleted ${shown(name)} [${id}] for good.`,
  alreadyEmpty: (unreached) => `The session archive is already empty.${unreached.length ? ` The session archive on ${unreached.map((m) => shown(m.name)).join(', ')} could not be reached and was not looked at.` : ''}`,
  emptied: ({ sessions, runs, steps, gone, failed, left }) => {
    const parts = [`Deleted for good: ${plural(sessions, 'session')}${runs ? `, ${plural(runs, 'app run')}` : ''}${steps ? `, the subagent steps of ${plural(steps, 'session')}` : ''}.`]
    if (gone.length) parts.push(`Not what the card named when it was answered (restored, deleted or deleted again meanwhile), so left alone: ${gone.map(shown).join(', ')}.`)
    if (failed.length) parts.push(`Stayed in the session archive: ${failed.map(failureText).join('; ')}`)
    if (left && left.sessions.length + left.runs.length + left.steps.length) parts.push(`The session archive now holds ${plural(left.sessions.length, 'session')}, ${plural(left.runs.length, 'app run')} and subagent steps of ${plural(left.steps.length, 'session')}.`)
    return parts.join(' ')
  },
  denied: (notDone) => 'The person did not approve it, so nothing was ' + notDone + '. Do not ask again unless they tell you to.',
  withdrawn: (notDone) => cardWithdrawn(notDone),
}
