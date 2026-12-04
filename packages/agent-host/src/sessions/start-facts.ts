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
}

/** The task mail of a start that worked: every start gives its task as mail that needs the child's reply (design §6), so one without is a fault of the flow */
export function taskMailOf(r: { taskMail?: string }): string {
  if (!r.taskMail) throw new Error('a start that worked has no task mail')
  return r.taskMail
}
