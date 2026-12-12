import { errorMessage } from '@cc/protocol'
import { z } from 'zod'
import type { PermissionPreset } from '@cc/protocol'
import type { AcrossFact } from '../kernel/across-fact.js'

/** Why a place's method cannot copy a project (#2677, `cloneOfOrigin`), as the start's refusal says (`RemoteStartTexts.cannotCopy`) */
export type CannotCopy = 'not_git' | 'no_origin' | 'local_origin'
// What a start tells its caller, as facts (design §5.8, §10), worded by `START_TEXTS` (tools/start-texts.ts)

/** A start that has its session. `note`: what the start could not check or chose instead of what was asked (an unchecked model, the difficulty's fallback) */
export type Started = { session: { id: string; name: string }; taskMail: string; project: string | null; machine: string | null; worktree: boolean; note?: string }

/** How a start that answered before it ended came out: its session, or why none was made */
export type StartTold = { started: Started } | { notStarted: { task: string; why: string } }

/** A caller at the deepest level the person allows (`level` null: its level could not be read) */
export type LevelHeld = { level: number | null; allowed: number }

export type StartTexts = {
  /** The notice a start that answered before it ended sends its caller */
  told(fact: StartTold): string
  /** Why a caller at the deepest level starts no session */
  levelHeld(fact: LevelHeld): string
  askerGone: string
  notGitRepo: string
  badBranch(asked: string): string
  noModel(tool: string, asked: string, models: readonly string[]): string
  noEffort(model: string, asked: string, efforts: readonly string[]): string
  startWithoutIt: string
  /** A named model or effort not checked: no list in time, an empty list, or a saved list that lacks it and no new one in time */
  choiceUnchecked(fact: { tool: string; model?: string; effort?: string; why: 'late' | 'empty' | 'stale' }, remedy: string): string
  startProjectGone(elsewhere: boolean): string
  otherProject(project: string): string
  /** Rides with the start's answer: a session outside any project asked for a worktree */
  startNoWorktree: string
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

/**
 * Why a start made no session (W20 "with its cause"), carried as its error's `data`: the step that failed (making the worktree, its setup, the
 * agent's own start, or `quitting`: Centralu began to restart or quit while it came up, a fact with no cause), the cause in the words of what
 * failed (git, the setup command, the agent CLI), and what it left behind
 */
const StartFailed = z.object({ step: z.enum(['worktree', 'worktree_setup', 'start', 'quitting']), cause: z.string(), left: z.array(LeftBehind) })
export type StartFailed = z.infer<typeof StartFailed>

/** A start's failure as its fact; an error without one is the agent's start failing with that error's own text */
export function startFailedOf(e: unknown): StartFailed {
  const data = StartFailed.safeParse(Reflect.get(Object(e), 'data'))
  return data.success ? data.data : { step: 'start', cause: errorMessage(e), left: [] }
}

/** What was left behind, as the window's sentence and the log say it */
export const leftText = (left: readonly LeftBehind[]): string => left.map((l) => `${l.what} ${l.name} was left: ${l.cause}`).join('; ')

/**
 * What a machine says of an `auto` caller's child (#1273, `LinkedSessions.hubAuto`): `auto`, it runs under `auto` there
 * too and no card is raised; otherwise it runs under `ask` (its switch is off)
 */
export type AutoThere = { auto: true } | { auto: false; withheld: 'machine_off' }

/** A start over the link, as facts: its refusals and the notes on a start that went, which the MCP module words (tools/remote-texts.ts) */
export type RemoteStartTexts = {
  /** Records a build before #1948 step 6 kept: the caller is told once what of them was lost */
  legacy(lost: readonly { name: string; machine: string; sessionId: string; owed: boolean; held: number }[]): string
  /** A start on a machine names no project there: neither one given nor the caller's own (owner question, S3-18) */
  machineNeedsProject: string
  noLinks: string
  noMachineNamed(machine: string): string
  noMail(machine: string): string
  autoUnknown(machine: string, said: AcrossFact): string
  denied(machine: string): string
  withdrawn: string
  notMade(tool: string, machine: string, said: AcrossFact): string
  /** A call the start needed on the machine (its place, the session made in a project there) did not go */
  notStarted(machine: string, said: AcrossFact): string
  /** Made there with no card and archived unstarted: the caller left `auto` (`now`), or the machine's auto switch went off; `kept`: why it could not be archived */
  madeAbove(o: { machine: string; name: string; now?: PermissionPreset; preset: PermissionPreset; kept?: AcrossFact }): string
  modelUnchecked(machine: string, model?: string, effort?: string): string
  lspNotPassed(machine: string): string
  autoNote(machine: string, there: AutoThere): string
  /** What a machine picks when no model is settled here (`agentChoice`) */
  machinePicks(machine: string): string
  /** A place (#2677) cannot be made of the project by its method (`cloneOfOrigin`), so nothing was asked or made */
  cannotCopy(machine: string, why: CannotCopy): string
  /** The machine's build has no places */
  older(machine: string): string
  /** The machine's clone of `key` failed, in its own sentence (`cloneFailure` there) */
  cloneFailed(machine: string, key: string, cause: string): string
  /** What a place holds, in the start's answer */
  placeNote(key: string, branch: string, base: string): string
  /** A project on a linked machine named with another machine: a place is made only of a project of this computer */
  placeOfLinked(project: string, machine: string): string
  /** The machine cannot be asked (`why`: NOT_REACHABLE, NOT_CONNECTED or a plain cause) */
  away(machine: string, said: AcrossFact): string
  /** The task mail to the child did not go */
  taskRefused(said: AcrossFact): string
}
