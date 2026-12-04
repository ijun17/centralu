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
  startMachineWithProject: string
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
  couldNotStart(error: string): string
  /** What a worktree's setup could not do, as Centralu's notice to the child (#841) */
  worktreeSetup(problems: readonly string[]): string
}

/** The task mail of a start that worked: every start gives its task as mail that needs the child's reply (design §6), so one without is a fault of the flow */
export function taskMailOf(r: { taskMail?: string }): string {
  if (!r.taskMail) throw new Error('a start that worked has no task mail')
  return r.taskMail
}
