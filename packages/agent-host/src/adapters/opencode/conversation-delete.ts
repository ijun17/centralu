import { isExecFailure } from '../../os/exec.js'

const NOT_AN_ARGUMENT = /^$|^-|\s/

export async function deleteOpenCodeConversation(externalId: string, run: (args: readonly string[]) => Promise<{ stdout: string }>): Promise<void> {
  if (NOT_AN_ARGUMENT.test(externalId)) throw new Error(`OpenCode could read ${JSON.stringify(externalId)} as an option, so nothing was deleted`)
  let answer: { stdout: string }
  try {
    answer = await run(['session', 'delete', '--standalone', externalId])
  } catch (e) {
    if (isExecFailure(e) && e.code === 1 && e.stderr.includes(`Session not found: ${externalId}`)) return
    throw e
  }
  if (!answer.stdout.includes(`Session ${externalId} deleted`)) throw new Error(`OpenCode did not say it deleted the conversation ${externalId}: ${answer.stdout.trim().slice(0, 300) || 'no answer'}`)
}
