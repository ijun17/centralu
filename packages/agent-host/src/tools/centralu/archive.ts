import { z } from 'zod'
import { shown, shownPath } from '../../kernel/place-labels.js'
import { trustedJsonText } from '../../kernel/json-value.js'
import type { TrashedRun, TrashedSession, TrashedSubagentSteps } from '@cc/protocol'
import { bytesText } from '../../kernel/bytes-text.js'
import type { ArchiveTexts, EmptyFailure } from '../../sessions/archive/index.js'
import { cardWithdrawn, counted, cardDenied, withoutStop } from '../../kernel/tool-answers.js'
import { trashFlow, command } from './command.js'
import { rows } from './projects.js'
import { dayText } from '../../timing.js'
import { NO_WINDOW, notListed } from './words.js'

/*
 * The session archive (#1219). Listing, and moving subagent steps there and back, act at once; deleting for good waits
 * for the person's card naming what goes. The flow passes the facts; `ARCHIVE_TEXTS` words each answer.
 */

const ARCHIVED_ID = z.string().describe('The id list_archive gives.')
const WHAT = z.enum(['session', 'steps']).optional()

export const ARCHIVE = [
  command('archive', {
    name: 'list_archive',
    about: 'Lists the session archive: archived sessions, kept app runs, archived subagent steps, and sessions whose subagent steps could be archived.',
    args: z.object({}),
    run: (_a, ctx) => trashFlow({ action: 'list' }, ctx),
  }),
  command('archive', {
    name: 'restore_subagent_steps',
    about: "Puts a session's archived subagent steps back under their cards. No card.",
    asks: (a) => `to restore ${trustedJsonText(a.sessionId)}`,
    args: z.object({ sessionId: ARCHIVED_ID }),
    run: ({ sessionId }, ctx) => trashFlow({ action: 'restore_steps', sessionId: sessionId.trim() }, ctx),
  }),
  command('archive', {
    name: 'archive_subagent_steps',
    about: "Archives a live session's subagent steps (its conversation stays); restore_subagent_steps brings them back. No card.",
    args: z.object({ sessionId: ARCHIVED_ID }),
    run: ({ sessionId }, ctx) => trashFlow({ action: 'archive_steps', sessionId: sessionId.trim() }, ctx),
  }),
  command('archive', {
    name: 'delete_archived',
    about: 'Deletes one archived session, or (what "steps") its archived subagent steps, for good. The person approves a card naming what goes first.',
    asks: (a) => `to delete ${trustedJsonText(a.sessionId)} from the archive`,
    args: z.object({ sessionId: ARCHIVED_ID, what: WHAT }),
    run: ({ sessionId, what }, ctx) => trashFlow({ action: 'delete', sessionId: sessionId.trim(), what: what ?? 'session' }, ctx),
  }),
  command('archive', {
    name: 'delete_all_archived',
    about: 'Deletes everything listed in the session archive for good, kept app runs included. The person approves a card naming what goes first.',
    asks: () => 'to empty the archive',
    args: z.object({}),
    run: (_a, ctx) => trashFlow({ action: 'empty' }, ctx),
  }),
]

/** What deleting an archived session for good takes with it besides its conversation, as the window's row says it */
function goesWith(s: TrashedSession): string[] {
  const parts: string[] = []
  if (s.conversationFile === 'remove') parts.push("the tool's own conversation file")
  if (s.worktree?.remove) parts.push(`the worktree at ${shownPath(s.worktree.path)}`)
  return parts
}

/** Where a row is kept, when it is not on this computer */
const where = (m: { machine?: string | null }) => (m.machine ? ` on the linked machine ${shown(m.machine)}` : '')

/** Machines whose session archive a call could not reach, as the card and the answer both begin it */
const archivesUnreached = (names: readonly string[]): string => `The session archive on ${names.join(', ')} could not be reached`

/** How many rows of a list name their items; the rest are counted */
const ROWS = 25

/** One archived session for list_archive */
function archivedLine(s: TrashedSession): string {
  const project = s.project ? `project ${shown(s.project.name)}${s.project.exists ? '' : ' (deleted)'}` : 'no project'
  const keeps = s.conversationFile === 'keep' ? '; its tool conversation file stays' : ''
  const goes = goesWith(s)
  return `- ${shown(s.name)} [${s.id}]${where(s)}: ${project}; archived ${dayText(s.deletedAt)}; ${counted(s.messages, 'message')}, ${bytesText(s.bytes)}${goes.length ? `; deleting for good also removes ${goes.join(' and ')}` : ''}${keeps}`
}

function stepsLine(t: TrashedSubagentSteps): string {
  return `- ${shown(t.name)} [${t.sessionId}]${where(t)}: ${counted(t.steps, 'step')} in ${counted(t.runs, 'run')}, ${bytesText(t.bytes)}, moved ${dayText(t.deletedAt)}`
}

function runLine(r: TrashedRun): string {
  return `- ${shown(r.sessionName)} of the app ${shown(r.app.name)}${where(r)}: ${counted(r.messages, 'message')}, ${bytesText(r.bytes)}, kept ${dayText(r.keptAt)}`
}

/** Why the archive did not take a session, from the reason word it named */
const NOT_ARCHIVED: Record<string, string> = {
  busy: 'it is being deleted right now. Try again once that is done',
  worktree_removing: 'its worktree is being removed right now. Try again once that is done',
}

function failureText(f: EmptyFailure): string {
  const what = f.what === 'runs' ? `The app runs${f.machine ? ` on ${shown(f.machine)}` : ''}` : f.what === 'session' ? shown(f.name) : `The subagent steps of ${shown(f.name)}`
  return `${what}: ${withoutStop(f.error)}`
}

/**
 * The archive commands' answers (design §10), from the facts the flow passes (sessions/archive/trash-flow.ts). `starredByPerson`: the
 * person's star keeps it, for a caller that cannot take the star off (an app, a session other than the Assistant)
 */
export const ARCHIVE_TEXTS: ArchiveTexts & { starredByPerson(label: string): string } = {
  noWindow: NO_WINDOW,
  listed: (trash, held) => {
    const out = [`The session archive: ${counted(trash.sessions.length, 'session')}, ${counted(trash.runs.length, 'app run')}, subagent steps of ${counted(trash.steps.length, 'session')}; ${bytesText(trash.bytes)} in all.`]
    if (trash.unreached.length) out.push(`Not listed: the session archive on ${trash.unreached.map((m) => shown(m.name)).join(', ')}, which could not be reached just now.`)
    if (trash.sessions.length) out.push('Sessions (delete_archived deletes one for good):', ...rows(trash.sessions, archivedLine, ROWS))
    if (trash.runs.length) out.push('Kept app runs (only delete_all_archived deletes these):', ...rows(trash.runs, runLine, ROWS))
    if (trash.steps.length) out.push('Subagent steps in the session archive (restore_subagent_steps; delete_archived what "steps"):', ...rows(trash.steps, stepsLine, ROWS))
    if (held?.sessions.length) {
      out.push(
        'Sessions holding subagent steps that archive_subagent_steps can move to the session archive:',
        ...rows(held.sessions, (h) => `- ${shown(h.name)} [${h.sessionId}]${where(h)}: ${counted(h.steps, 'step')} in ${counted(h.runs, 'run')}, ${bytesText(h.bytes)}`, ROWS),
      )
    }
    if (!trash.sessions.length && !trash.runs.length && !trash.steps.length) out.push('The session archive is empty.')
    return out.join('\n')
  },
  stepsArchived: ({ sessionId, steps, bytes }) =>
    steps
      ? `Moved ${counted(steps, 'subagent step')} (${bytesText(bytes)}) of ${sessionId} to the session archive. Its conversation and launch cards stay; a subagent still running goes on writing its new steps under its card. restore_subagent_steps puts them back.`
      : `${sessionId} holds no subagent steps to move.`,
  notListed: (id) => `${notListed(id)} Nothing was archived.`,
  cannotArchive: 'This host cannot archive a session from here.',
  starredByPerson: (label) => `${label} is starred by the person.`,
  notArchived: ({ id, name }, reason) => `${shown(name)} [${id}] was not archived: ${NOT_ARCHIVED[reason] ?? `it was refused (${reason})`}.`,
  stepsRestored: (id) => `Put the archived subagent steps of ${id} back under their launch cards.`,
  noStepsToDelete: (id) => `${id} has no subagent steps in the session archive; list_archive shows what is there. Nothing was deleted.`,
  stepsDeleted: (name) => `Deleted the archived subagent steps of ${shown(name)} for good.`,
  notToDelete: (id) => `${id} is not in the session archive (only a session in the session archive can be deleted for good); list_archive shows what is. Nothing was deleted.`,
  deleted: ({ name, id }) => `Deleted ${shown(name)} [${id}] for good.`,
  alreadyEmpty: (unreached) => `The session archive is already empty.${unreached.length ? ` ${archivesUnreached(unreached.map((m) => shown(m.name)))} and was not looked at.` : ''}`,
  emptied: ({ sessions, runs, steps, gone, failed, left }) => {
    const parts = [`Deleted for good: ${counted(sessions, 'session')}${runs ? `, ${counted(runs, 'app run')}` : ''}${steps ? `, the subagent steps of ${counted(steps, 'session')}` : ''}.`]
    if (gone.length) parts.push(`Not what the card named when it was answered (deleted meanwhile), so left alone: ${gone.map(shown).join(', ')}.`)
    if (failed.length) parts.push(`Stayed in the session archive: ${failed.map(failureText).join('; ')}`)
    if (left && left.sessions.length + left.runs.length + left.steps.length) parts.push(`The session archive now holds ${counted(left.sessions.length, 'session')}, ${counted(left.runs.length, 'app run')} and subagent steps of ${counted(left.steps.length, 'session')}.`)
    return parts.join(' ')
  },
  denied: (notDone) => cardDenied(`nothing was ${notDone}`),
  withdrawn: (notDone) => cardWithdrawn(notDone),
  goesWith,
  where,
  archivesUnreached,
}
