import type { AppToolSpec } from '../adapters/contract.js'

// The sessions module's flows' refusals and notices an agent reads, as facts the MCP module words (design §10, `FLOW_TEXTS`)

/** A project of a lookup's answer, with the machine it is on (null: this computer) and why that machine cannot be asked */
export type ProjectChoice = { name: string; id: string; machine: string | null; away?: string }

/** Why add_project stops before the card: where, and what is there */
export type FolderRefused = { where: string; why: 'missing' | 'file' } | { where: string; why: 'project'; project: { name: string; id: string } }

/** A project a linked machine's session asks, and the name of this computer it is on */
export type AskedHere = { project: string; here: string }

export type FlowTexts = {
  noMachineLinked: string
  noMachineNamed(named: string): string
  ownSettings: string
  noSuchSession(id: string): string
  appMadeHere: string
  noProjectGiven: string
  noProjectNamed(ref: string, like: readonly string[]): string
  projectsMissing(ref: string, missing: readonly { machine: string; why: string }[]): string
  projectMachineDown(ref: string, machine: string, why: string): string
  projectAmbiguous(choices: readonly ProjectChoice[]): string
  projectAway(one: ProjectChoice & { machine: string; away: string }): string
  folderRefused(fact: FolderRefused): string
  folderChanged(fact: FolderRefused): string
  /** The person's answer to add_project's or create_project's card: denied, or withdrawn (null) */
  projectCard(decision: 'deny' | null, nothing: 'added' | 'made'): string
  cloning(git: string, where: string): string
  callerGone: string
  projectGone: string
  /** The person's answer to a cross-project card (#371), for a project here or on a linked machine: denied, or withdrawn (null) */
  reachAnswer(from: string, to: { project: string; machine?: string }, decision: 'deny' | null): string
  updatesUnavailable: string
  applyUnavailable: string
  appAgentCannotApply: string
  safeCannotApply: string
  applyAnswer(decision: 'deny' | null): string
  busyWhileAsked: string
  asksOff(fact: { here: string; machine: string }): string
  noMailHere(here: string): string
  noProjectHere(fact: { wanted: string; here: string; projects: readonly string[] }): string
  askStillWorking(to: AskedHere, session: string): string
  askGiveTask(to: AskedHere, session: string): string
  askProjectRemoved(to: AskedHere): string
  askAnswer(to: AskedHere, decision: 'deny' | null): string
  asksTurnedOff(to: AskedHere, machine: string): string
  cancelled: string
  askSessionGone(to: AskedHere, session: string): string
  askNotHanded(to: AskedHere, error: string): string
  askDidNotFinish(to: AskedHere, session: string, failed: string): string
  /** No one ordinary session of the asked project is named by `wanted` (or none is named and there are several, or none) */
  askNoSession(to: AskedHere, wanted: string | undefined, sessions: readonly { id: string; name: string; state: string; lastActive: string | null }[]): string
  /** The message an asked session receives from a linked machine's session (#1186): who asks, and how the answer travels back */
  askFrame(from: { project: string; name: string; machine: string }, task: string): string
  /** The project-trust gate's refusal of `boundary`; `toAgent`: a session asked, not the person */
  untrusted(project: string | null, boundary: string, toAgent: boolean): string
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
  takesNoMail(session: string): string
  mailNotSent(session: string, error: string): string
  appNotHere(app: string): string
  appNoTool(app: string, tool: string, tools: readonly string[]): string
  appWrongArgs(tool: string, issues: string, schema: unknown): string
  appCallDenied: string
  /** The card for an app call not answered within `seconds`, so withdrawn */
  appCardLate(seconds: number): string
  appCardWithdrawn: string
  /** The host's `run_status` tool, added to every app's list */
  runStatusSpec: AppToolSpec
  runNeedsId: string
  runRunning(runId: string, seconds: number): string
  runFinished(runId: string, status: string, durationMs: number): string
  runUnknown(runId: string): string
  /** A run whose result is no longer kept: its status from the app's run log */
  runLogged(runId: string, status: string, error: string | null): string
  /** An app call that ended with no result of the app's: cancelled, refused or failed */
  appCallEnded(status: string, error: string | null): string
  notStopped: string
  notRunningHere: string
  callerGoneLower: string
  noAppToCheck: string
  notEditable(given: string): string
  cannotAttach: string
  attachNeedsProject: string
  appAmbiguous(id: string, refs: readonly string[]): string
  appProjectAmbiguous(project: string, choices: readonly ProjectChoice[]): string
}
