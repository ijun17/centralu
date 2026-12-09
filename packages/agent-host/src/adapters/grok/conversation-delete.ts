/**
 * Deletes a Grok Build conversation with its own CLI, `grok sessions delete <id>` (measured on 1.0.106): it finds the
 * session by id from any folder and exits 0 either way, so its answer on stdout says what happened: `Deleted session <id>`,
 * or `Session '<id>' not found.` for one already gone, which is what was asked for. Any other answer is thrown, so the purge
 * stops rather than say a file went that may still be there (contract.ts)
 */
export async function deleteGrokConversation(externalId: string, run: (args: readonly string[]) => Promise<{ stdout: string }>): Promise<void> {
  const { stdout } = await run(['sessions', 'delete', externalId])
  if (!/^Deleted session |not found/.test(stdout.trim())) throw new Error(`Grok Build did not delete the conversation ${externalId}: ${stdout.trim().slice(0, 300) || 'no answer'}`)
}
