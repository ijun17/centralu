import { randomBytes } from 'node:crypto'
import { AGENT_CHECK_STEP_MS, errorMessage, type AgentCheckStep, type NormalizedEvent } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import { raceTimeout, withTimeout } from '../../timing.js'
import { launchedIn } from '../acp/profile.js'
import { AcpSession } from '../acp/session.js'
import { STOP_CONFIRM_MS } from '../core/stop-wait.js'
import { ownLaunch, notFound, ownProfile } from './index.js'

const FIRST_WORDS_MS = 10_000

const newWord = () => `word-${randomBytes(3).toString('hex')}`

export async function checkAgent(command: string, tell: (step: AgentCheckStep) => void): Promise<void> {
  const { files, paths, env } = realOs()
  const profile = ownProfile({ id: 'check', name: 'The agent', command })
  const label = profile.descriptor.label
  const cwd = files.realpathSync(files.mkdtempSync(paths.path.join(env.temp, 'centralu-check-')))
  let session: AcpSession | undefined
  let heard: NormalizedEvent[] = []
  let spoke = () => {}

  const hear = (e: NormalizedEvent): void => {
    heard.push(e)
    if (e.type === 'message_delta') spoke()
    if (e.type === 'question_request') session?.answerQuestion(e.requestId, e.questions.map((q) => ({ question: q.question, answers: q.options.slice(0, 1).map((o) => o.label) })))
  }
  const has = (type: NormalizedEvent['type']): boolean => heard.some((e) => e.type === type)
  const refusal = (): string | undefined => heard.find((e) => e.type === 'error')?.error.message
  const words = (): string => heard.map((e) => (e.type === 'message_delta' ? e.text : '')).join('').trim()
  const open = async (resumeExternalId?: string): Promise<AcpSession> => {
    const launch = ownLaunch(command)
    if (!launch) throw new Error(notFound(command))
    session = new AcpSession({ sessionId: 'check', cwd, projectTrusted: false, ...(resumeExternalId ? { resumeExternalId } : {}) }, hear, {
      label,
      spec: launchedIn(launch, cwd),
      start: {},
      login: '',
      version: () => profile.installedVersion(),
      stopConfirmMs: STOP_CONFIRM_MS,
      capabilities: profile.capabilities,
      keepModels: async () => {},
    })
    await session.ready
    heard = []
    return session
  }
  const ask = async (to: AcpSession, ...texts: string[]): Promise<void> => {
    await Promise.all(texts.map((text) => to.sendTracked(text)))
    if (refusal()) throw new Error(refusal())
  }
  const wants = (word: string): void => {
    if (!words().includes(word)) throw new Error(words() ? `It answered "${words().slice(0, 200)}", not "${word}"` : 'It answered nothing')
  }
  const first = newWord()
  const second = newWord()
  let agent!: AcpSession
  const steps: [what: string, play: () => Promise<boolean | void>][] = [
    ['Starts and answers', async () => {
      agent = await open()
      await ask(agent, `This checks how you are connected to Centralu. Remember the word ${first}. Answer with that word alone.`)
      wants(first)
    }],
    ['Shows the commands it runs', async () => {
      await ask(agent, 'Run the command "echo centralu" in your shell. Then answer with what it printed.')
      return has('tool_call')
    }],
    ['Asks you a question', async () => {
      await ask(agent, 'Ask me whether I like red or blue, with the tool you have for asking the user. If you have no such tool, say so.')
      return has('question_request')
    }],
    ['Takes a message sent while it works', async () => {
      await ask(agent, 'Count from 1 to 20, one number a line.', `Answer with the word ${second} alone.`)
      wants(second)
    }],
    ['Stops', async () => {
      const began = new Promise<void>((resolve) => (spoke = resolve))
      const turn = agent.sendTracked('Write a story of 2000 words.').catch(() => {})
      await raceTimeout(Promise.race([began, turn]), FIRST_WORDS_MS, undefined)
      agent.interrupt()
      await turn
      if (!heard.some((e) => e.type === 'state_change' && e.reason === 'interrupted')) throw new Error('It went on to the end of its answer')
    }],
    ['Goes on in a new process', async () => {
      const conversation = agent.externalId
      await agent.dispose()
      agent = await open(conversation ?? undefined)
      await ask(agent, 'Which word did I ask you to remember? Answer with that word alone.')
      wants(first)
    }],
  ]

  try {
    for (const [what, play] of steps) {
      heard = []
      const done = await withTimeout(play(), AGENT_CHECK_STEP_MS, 'This step').then(
        (offers): AgentCheckStep => ({ what, how: offers === false ? 'none' : 'works' }),
        (e: unknown): AgentCheckStep => ({ what, how: 'failed', said: (refusal() ?? errorMessage(e)).slice(0, 500) }),
      )
      tell(done)
      if (done.how === 'failed') break
    }
  } finally {
    await session?.dispose().catch(() => {})
    await files.promises.rm(cwd, { recursive: true, force: true }).catch(() => {})
  }
}
