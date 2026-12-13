export async function deleteGrokConversation(externalId: string, run: (args: readonly string[]) => Promise<{ stdout: string }>): Promise<void> {
  const answer = (await run(['sessions', 'delete', '--', externalId])).stdout.trim()
  if (answer !== `Deleted session ${externalId}` && answer !== `Session '${externalId}' not found.`) {
    throw new Error(`Grok Build did not delete the conversation ${externalId}: ${answer.slice(0, 300) || 'no answer'}`)
  }
}
