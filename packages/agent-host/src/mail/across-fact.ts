/** How the attempt to connect a machine that a call waited on stands: still under way, or failed, in the window's words */
export type ConnectAttempt = { underWay: true } | { failed: string }

/**
 * Why a call to another computer did not go (a send, or an act on a machine's session or project), as facts (design §10: sessions/ and mail/ pass facts, tools/ words them, tools/remote-texts.ts `acrossRefused`).
 * `refused`: the other side refused it, `why` its word (`HubMailResult.why`, or the code of its error); `failed`: the call went wrong without a word
 * for why (an error coded `internal`, or none), `cause` that error's own text (a git, OS or link error passed on as data); `unsure`: the link failed
 * during the send, so it may have arrived; `unreadable`: it answered in a shape this build does not read; `no_tool`: it has no agent tool to start a
 * session with
 */
export type AcrossFact =
  /**
   * `waitsForPerson`: nothing here connects it until the person does (`NOT_CONNECTED`); `attempt`: how this computer's attempt to connect it
   * failed (`RoutedMachine.whyDown`, #1532), so an agent can tell a machine that is off from one whose ssh is refused
   */
  | { fact: 'away'; computer: string; waitsForPerson?: true; attempt?: ConnectAttempt }
  | { fact: 'unlinked' | 'connecting' | 'older' | 'parent_gone' | 'unreadable' | 'no_tool'; computer: string }
  | { fact: 'no_project' }
  | { fact: 'unsure'; computer: string; error: string | null }
  /** A call that had no answer within `within` ms (null: not said), or whose link dropped before its answer: it may or may not have been done */
  | { fact: 'no_answer'; computer: string; within: number | null }
  | { fact: 'dropped'; computer: string }
  /** `data`: the refusal's fact as the other side sent it (protocol.md §5), unchecked until the call's owner reads it with its schema */
  | { fact: 'refused'; computer: string; why: string; data?: unknown }
  | { fact: 'failed'; computer: string; cause: string }
  | { fact: 'parent_unknown' | 'empty' | 'no_session' }
  | { fact: 'not_kept'; error: string }
