import { AGENT_CHECK_SAYS } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import { shippedPath } from '../../os.js'
import { checkAgent } from './check.js'

const commandLineOf = (words: readonly string[]): string => words.map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(' ')

export const checkProgram = (): string => commandLineOf([realOs().env.execPath, process.argv[1] ?? '', 'check-agent'])

function guide(): string {
  const file = shippedPath([new URL('./own-agents.md', import.meta.url), new URL('../../../../../docs/own-agents.md', import.meta.url)], 'The guide was not found')
  return realOs().files.readFileSync(file, 'utf8').replace('centralu check-agent', checkProgram)
}

export async function checkFromShell(words: readonly string[], print: (line: string) => void): Promise<number> {
  const [command = ''] = words.length > 1 || realOs().files.existsSync(words[0] ?? '') ? [commandLineOf(words)] : words
  if (!command) {
    print(guide())
    return 0
  }
  print(`A few short turns with the agent, on the agent's own account.`)
  let failed = false
  await checkAgent(command, ({ what, how, said }) => {
    failed ||= how === 'failed'
    print(`${what}: ${AGENT_CHECK_SAYS[how]}${said ? `. ${said}` : ''}`)
  })
  return failed ? 1 : 0
}
