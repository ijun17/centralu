import { isExecFailure } from '../../os/exec.js'

/**
 * Deletes an OpenCode conversation with its own CLI, `opencode session delete <id>` (measured on 1.19.4): it finds the
 * session by id from any folder, and one already gone exits 1 with `Session not found: <id>` on stderr, which is what was
 * asked for. `--pure` keeps the plugins out; any other failure is thrown, so the purge stops (contract.ts)
 */
export async function deleteOpenCodeConversation(externalId: string, run: (args: readonly string[]) => Promise<unknown>): Promise<void> {
  try {
    await run(['session', 'delete', '--pure', externalId])
  } catch (e) {
    if (!(isExecFailure(e) && e.code === 1 && /Session not found/.test(e.stderr))) throw e
  }
}
