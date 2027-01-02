import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentCheckStep } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import { removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { checkFromShell } from './check-agent.js'
import { checkAgent } from './check.js'
import { guideExample } from './guide-example.test-helpers.js'
import { ownLaunch } from './index.js'

let dir = ''
beforeEach(() => {
  dir = tempRoot('cc-own-')
  for (const home of ['HOME', 'USERPROFILE']) vi.stubEnv(home, dir)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await removeTree(dir)
})

const checked = async (command: string) => {
  const steps: AgentCheckStep[] = []
  await checkAgent(command, (step) => steps.push(step))
  return steps
}
const shell = async (...words: string[]) => {
  const said: string[] = []
  return { code: await checkFromShell(words, (line) => said.push(line)), said }
}

it("the guide's example passes the check as it stands, from a folder with a space", async () => {
  expect(await checked(guideExample(dir))).toEqual([
    { what: 'Starts and answers', how: 'works' },
    { what: 'Shows the commands it runs', how: 'none' },
    { what: 'Asks you a question', how: 'none' },
    { what: 'Takes a message sent while it works', how: 'works' },
    { what: 'Stops', how: 'works' },
    { what: 'Goes on in a new process', how: 'works' },
  ])
}, 120_000 * SLOW)

it('ends at the first thing that does not work, with what the program said', async () => {
  const { files, env, paths } = realOs()
  const broken = paths.path.join(dir, 'broken.mjs')
  files.writeFileSync(broken, "console.error('no key is set'); process.exit(3)")
  expect(await checked(`"${env.execPath}" "${broken}"`)).toEqual([{ what: 'Starts and answers', how: 'failed', said: expect.stringContaining('no key is set') }])
  expect(await checked('no-such-program-here acp')).toEqual([{ what: 'Starts and answers', how: 'failed', said: 'no-such-program-here was not found on this computer. Check the command in Settings → Agents.' }])
}, 60_000 * SLOW)

it('in a terminal it names the account first and ends with 1 when something fails; without a command it prints the guide with the program of this computer', async () => {
  const failed = await shell('no-such-program-here', 'acp')
  expect(failed).toEqual({ code: 1, said: [expect.stringContaining("the agent's own account"), expect.stringMatching(/^Starts and answers: does not work\. no-such-program-here was not found/)] })
  const { files, paths } = realOs()
  const spaced = paths.path.join(dir, 'a b')
  files.writeFileSync(spaced, '')
  expect((await shell(spaced)).said.at(-1), 'one path with a space').not.toContain('was not found')
  const guide = await shell()
  expect(guide.code).toBe(0)
  expect(guide.said.join()).toContain(`${realOs().env.execPath.includes(' ') ? '"' : ''}${realOs().env.execPath}`)
  expect(guide.said.join()).not.toContain('centralu check-agent')
})

it('reads a command as one line: double quotes around a space, plain backslashes, no relative path', () => {
  const { files, env, paths } = realOs()
  const program = paths.path.join(dir, 'a program')
  files.writeFileSync(program, '')
  expect(ownLaunch(`"${program}" --to "C:\\some where\\x" --name="a b" ''`)).toEqual({ command: program, args: ['--to', 'C:\\some where\\x', '--name=a b', "''"] })
  expect(ownLaunch(env.execPath.includes(' ') ? `"${env.execPath}"` : env.execPath)).toMatchObject({ command: env.execPath })
  expect(ownLaunch('./my-agent acp')).toBeNull()
  expect(ownLaunch(`"${program}.gone"`)).toBeNull()
})
