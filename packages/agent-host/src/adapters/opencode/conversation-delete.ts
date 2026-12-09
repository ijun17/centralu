import { isExecFailure } from '../../os/exec.js'

/**
 * What its CLI could read as an option or as nothing: it refuses `--`, and `--help`, `-v` or an empty id exits 0 having
 * deleted nothing (1.19.4). Any other id is OpenCode's to judge: one it does not know answers `Session not found`, one of
 * another shape fails, so a newer id shape still deletes
 */
const NOT_AN_ARGUMENT = /^$|^-|\s/

/**
 * Deletes an OpenCode conversation with its own CLI, `opencode session delete <id>` (measured on 1.19.4): it finds the
 * session by id from any folder, and one already gone exits 1 with `Session not found: <id>` on stderr, which is what was
 * asked for. `--pure` keeps the plugins out; any other failure is thrown, so the purge stops (contract.ts)
 */
export async function deleteOpenCodeConversation(externalId: string, run: (args: readonly string[]) => Promise<unknown>): Promise<void> {
  if (NOT_AN_ARGUMENT.test(externalId)) throw new Error(`OpenCode could read ${JSON.stringify(externalId)} as an option, so nothing was deleted`)
  try {
    await run(['session', 'delete', '--pure', externalId])
  } catch (e) {
    if (!(isExecFailure(e) && e.code === 1 && e.stderr.includes(`Session not found: ${externalId}`))) throw e
  }
}
