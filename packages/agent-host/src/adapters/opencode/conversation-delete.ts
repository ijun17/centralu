import { isExecFailure } from '../../os/exec.js'

/**
 * A session id as OpenCode 1.19.4 makes it (`src/id/id.ts`): `ses_`, 12 hex digits of time, 14 base62 characters. Its CLI
 * reads the id as an argument it cannot mark with `--` (it refuses one), so an id of another shape (`--help`, empty)
 * could be read as an option, which exits 0 having deleted nothing
 */
const SESSION_ID = /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/

/**
 * Deletes an OpenCode conversation with its own CLI, `opencode session delete <id>` (measured on 1.19.4): it finds the
 * session by id from any folder, and one already gone exits 1 with `Session not found: <id>` on stderr, which is what was
 * asked for. `--pure` keeps the plugins out; any other failure is thrown, so the purge stops (contract.ts)
 */
export async function deleteOpenCodeConversation(externalId: string, run: (args: readonly string[]) => Promise<unknown>): Promise<void> {
  if (!SESSION_ID.test(externalId)) throw new Error(`Not an OpenCode session id, so nothing was deleted: ${JSON.stringify(externalId)}`)
  try {
    await run(['session', 'delete', '--pure', externalId])
  } catch (e) {
    if (!(isExecFailure(e) && e.code === 1 && e.stderr.includes(`Session not found: ${externalId}`))) throw e
  }
}
