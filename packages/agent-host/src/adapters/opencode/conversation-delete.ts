import { isExecFailure } from '../../os/exec.js'

/**
 * What its CLI could read as an option or as nothing: it refuses `--`, and `--help` or `-v` exits 0 having deleted nothing
 * (1.19.4; an empty id exits 1, refused here all the same). Any other id is OpenCode's to judge: one it does not know
 * answers `Session not found`, one of another shape fails, so a newer id shape still deletes
 */
const NOT_AN_ARGUMENT = /^$|^-|\s/

/**
 * Deletes an OpenCode conversation with its own CLI, `opencode session delete <id>` (measured on 1.19.4): it finds the
 * session by id from any folder. Only its own answers for that id count: `Session <id> deleted` on stderr with exit 0 (a
 * bare `help` also exits 0, with its usage), or `Session not found: <id>` with exit 1 for one already gone, which is what
 * was asked for. `--pure` keeps the plugins out; any other end is thrown, so the purge stops (contract.ts)
 */
export async function deleteOpenCodeConversation(externalId: string, run: (args: readonly string[]) => Promise<{ stderr: string }>): Promise<void> {
  if (NOT_AN_ARGUMENT.test(externalId)) throw new Error(`OpenCode could read ${JSON.stringify(externalId)} as an option, so nothing was deleted`)
  let answer: { stderr: string }
  try {
    answer = await run(['session', 'delete', '--pure', externalId])
  } catch (e) {
    if (isExecFailure(e) && e.code === 1 && e.stderr.includes(`Session not found: ${externalId}`)) return
    throw e
  }
  if (!answer.stderr.includes(`Session ${externalId} deleted`)) throw new Error(`OpenCode did not say it deleted the conversation ${externalId}: ${answer.stderr.trim().slice(0, 300) || 'no answer'}`)
}
