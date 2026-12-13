import { isExecFailure } from '../../os/exec.js'

const NOT_AN_ARGUMENT = /^$|^-|\s/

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
