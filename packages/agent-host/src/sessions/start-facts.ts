import { errorMessage } from '@cc/protocol'
import { z } from 'zod'
import { rpcError } from '../rpc-error.js'

/*
 * What a start tells its caller, as facts (design §5.8, §10): the sessions module says what happened, the MCP module words it
 * (`START_TEXTS`, tools/start-texts.ts), as the mailbox's `MailTexts` are worded. The host plugs the words in.
 */

/** A start that has its session. `note`: what the start could not check or chose instead of what was asked (an unchecked model, the difficulty's fallback) */
export type Started = { session: { id: string; name: string }; taskMail: string; project: string | null; machine: string | null; worktree: boolean; note?: string }

/** How a start that answered before it ended came out: its session, or why none was made */
export type StartTold = { started: Started } | { notStarted: { task: string; why: string } }

/** A caller at the deepest level the person allows (`level` null: its level could not be read) */
export type LevelHeld = { level: number | null; allowed: number }

/** The words of a start's facts, which the MCP module writes */
export type StartTexts = {
  /** The notice a start that answered before it ended sends its caller */
  told(fact: StartTold): string
  /** Why a caller at the deepest level starts no session */
  levelHeld(fact: LevelHeld): string
  startDenied: string
  startWithdrawn: string
  startUntrusted: string
  askerGone: string
  notGitRepo: string
  badBranch(asked: string): string
  noModel(tool: string, asked: string, models: readonly string[]): string
  noEffort(model: string, asked: string, efforts: readonly string[]): string
  startWithoutIt: string
  /** A named model or effort not checked: no list in time, an empty list, or a saved list that lacks it and no new one in time */
  choiceUnchecked(fact: { tool: string; model?: string; effort?: string; why: 'late' | 'empty' | 'stale' }, remedy: string): string
  startNoProject: string
  startProjectGone(elsewhere: boolean): string
  /** Rides with the start's answer: a session outside any project asked for a worktree */
  startNoWorktree: string
  startNoAdapter: string
  startNoTool(tool: string, installed: readonly string[]): string
  startCannotOutside(label: string, can: readonly string[]): string
  /** The remedy a retired model chosen by the person's setting for `difficulty` names, and the refusal that names the setting */
  startSettingRemedy(difficulty: string): string
  startSettingRefused(error: string, difficulty: string): string
  startCannotTake(label: string, detail: string): string
  noSessionCreated: string
  couldNotStart(fact: StartFailed): string
  /** What a worktree's setup could not do, as Centralu's notice to the child (#841) */
  worktreeSetup(problems: readonly string[]): string
}

/** The task mail of a start that worked: every start gives its task as mail that needs the child's reply (design §6), so one without is a fault of the flow */
export function taskMailOf(r: { taskMail?: string }): string {
  if (!r.taskMail) throw new Error('a start that worked has no task mail')
  return r.taskMail
}

/** What a start that failed could not take away of the worktree it made for the session: its folder or its branch, with git's own words */
const LeftBehind = z.object({ what: z.enum(['worktree', 'branch']), name: z.string(), cause: z.string() })
export type LeftBehind = z.infer<typeof LeftBehind>

/** Why an archived session's worktree that holds the asked branch was kept: nothing of its work is lost by a start */
const ArchivedKept = z.discriminatedUnion('why', [
  z.object({ why: z.literal('busy') }),
  z.object({ why: z.literal('unreadable'), cause: z.string() }),
  z.object({ why: z.literal('changes_unknown') }),
  z.object({ why: z.literal('changes'), files: z.number(), more: z.boolean() }),
  z.object({ why: z.literal('commits_unknown') }),
  z.object({ why: z.literal('commits'), count: z.number() }),
  z.object({ why: z.literal('restored') }),
  z.object({ why: z.literal('occupied'), sessions: z.array(z.string()) }),
])
export type ArchivedKept = z.infer<typeof ArchivedKept>

/** Why the worktree was not made, when Centralu refused it rather than git failing (`WorktreeSessions.createWorktree`) */
const WorktreeRefused = z.discriminatedUnion('reason', [
  z.object({ reason: z.literal('bad_branch'), branch: z.string() }),
  z.object({ reason: z.literal('no_base'), base: z.string() }),
  /** The local branch has commits the remote's lacks (`commits` null: how many could not be told) */
  z.object({ reason: z.literal('branch_ahead'), branch: z.string(), there: z.string(), commits: z.number().nullable() }),
  z.object({ reason: z.literal('branch_in_session'), branch: z.string(), path: z.string(), session: z.string() }),
  z.object({ reason: z.literal('branch_elsewhere'), branch: z.string(), path: z.string() }),
  z.object({ reason: z.literal('branch_in_archived'), branch: z.string(), path: z.string(), session: z.string(), kept: ArchivedKept }),
])
export type WorktreeRefused = z.infer<typeof WorktreeRefused>

/**
 * Why a start made no session (W20 "with its cause"), carried as its error's `data`: the step that failed (making the worktree, its setup, the
 * agent's own start, or `quitting`: Centralu began to restart or quit while it came up, a fact with no cause), the cause in the words of what
 * failed (git, the setup command, the agent CLI), what it left behind, and `refused` when Centralu refused the worktree (the cause is then the
 * window's sentence)
 */
const StartFailed = z.object({ step: z.enum(['worktree', 'worktree_setup', 'start', 'quitting']), cause: z.string(), left: z.array(LeftBehind), refused: WorktreeRefused.optional() })
export type StartFailed = z.infer<typeof StartFailed>

/** The fact an error carries, if it is a start's failure */
export const startFailedIn = (e: unknown): StartFailed | null => {
  const data = StartFailed.safeParse(Reflect.get(Object(e), 'data'))
  return data.success ? data.data : null
}

/** A start's failure as its fact; an error without one is the agent's start failing with that error's own text */
export const startFailedOf = (e: unknown): StartFailed => startFailedIn(e) ?? { step: 'start', cause: errorMessage(e), left: [] }

/** The worktree Centralu refused to make: the window's sentence, with the fact as a start's failure */
export const worktreeRefused = (sentence: string, refused: WorktreeRefused) =>
  rpcError(`Could not create the worktree: ${sentence}`, 'internal', { data: { step: 'worktree', cause: sentence, left: [], refused } satisfies StartFailed })

/** What was left behind, as the window's sentence and the log say it */
export const leftText = (left: readonly LeftBehind[]): string => left.map((l) => `${l.what} ${l.name} was left: ${l.cause}`).join('; ')
