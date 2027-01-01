import type { Attachment, BackgroundTask, NormalizedEvent } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, SessionHandle } from '../contract.js'
import { fakeApps, fakeCentraluTools } from './fakes.test-helpers.js'
import type { ReplayState } from './replay.test-helpers.js'

export type Driver = {
  readonly events: NormalizedEvent[]
  readonly tool: string
  readonly adapter: AgentAdapter
  readonly cwd: string
  seed(files: Record<string, string | Buffer>): void
  session(): SessionHandle
  waitFor(label: string, pick: (e: NormalizedEvent) => boolean): Promise<NormalizedEvent>
  reopen(): Promise<void>
  kill(): void
}

const ACP_TOOLS: readonly string[] = ['opencode', 'grok']
const ANY_TOOL: readonly string[] = [...ACP_TOOLS, 'claude', 'codex']
const CLI_TOOLS: readonly string[] = ['claude', 'codex']

export type Scenario = {
  name: string
  tools?: readonly string[]
  model?: string
  signedOut?: boolean
  provider?: 'rate-limited'
  settings?: 'mcp' | 'tasks' | 'dont-ask'
  files?: Record<string, string | Buffer>
  session?: () => Partial<CreateSessionOpts>
  run(d: Driver): Promise<void>
}

export const UNREAD_ID = '00000009-0000-4000-8000-ce47a1ce47a1'

const ended = (e: NormalizedEvent) => e.type === 'turn_complete' || e.type === 'error' || (e.type === 'state_change' && e.state === 'waiting_input')
const turn = async (d: Driver, text: string, opts?: { compact?: boolean; attachments?: readonly Attachment[] }) => {
  d.session().send(text, opts)
  return d.waitFor(`the end of the turn "${text.slice(0, 30)}"`, ended)
}
const closedConversation = async (d: Driver, text: string): Promise<string> => {
  await turn(d, text)
  const id = d.session().externalId
  if (!id) throw new Error('the session has no conversation id')
  await d.session().dispose()
  return id
}

const readBack = async (d: Driver, id: string, text: string): Promise<void> => {
  const lines = await d.adapter.readExternalHistory!(id, d.cwd, 200)
  if (!lines.some((l) => l.role === 'user' && l.text === text)) throw new Error(`the conversation read back has no line "${text}"`)
}

const PNG =Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64')
const PNG_32 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJ0lEQVR42u3NsQkAAAjAsP7/tF7hIASyp6lTCQQCgUAgEAgEgi/BAjLD/C5w/SM9AAAAAElFTkSuQmCC', 'base64')
const PNG_OVER_1K = Buffer.concat([PNG_32, Buffer.alloc(800)])

const PIC_SERVER = `import { createInterface } from 'node:readline'
const results = {
  initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'pic', version: '1' } },
  'tools/list': { tools: [{ name: 'shot', description: 'Says what is in the picture', inputSchema: { type: 'object', properties: {} } }] },
  'tools/call': { content: [{ type: 'text', text: 'a red kite' }, { type: 'image', mimeType: 'image/png', data: '${PNG_32.toString('base64')}' }] },
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result: results[method] ?? {} }))
})
`

export const SCENARIOS: readonly Scenario[] = [
  {
    name: 'tools',
    tools: ['claude'],
    async run(d) {
      d.seed({ 'note.txt': 'The sky is red.\n' })
      await turn(d, 'Use the Read tool on note.txt, then the Edit tool to change the word red to blue in it, then run the shell command: touch tools-done.txt . Then say done.')
    },
  },
  {
    name: 'background',
    tools: ['claude'],
    async run(d) {
      d.session().send('Start this in the background with the Bash tool (run_in_background): sleep 4 && echo bg-done . Then say started and end your turn.')
      await d.waitFor('the background task', (e) => e.type === 'background_tasks' && e.live.length > 0)
      await d.waitFor('the end of the first turn', ended)
      await d.waitFor('the task ended', (e) => e.type === 'background_tasks' && (e.ended?.length ?? 0) > 0)
      await d.waitFor('the end of the turn that reports it', ended)
    },
  },
  {
    name: 'background-agent',
    tools: ['claude'],
    async run(d) {
      d.session().send(
        'Use the Agent tool with run_in_background set to true to start one subagent. The subagent is to run this with the Bash tool: sleep 15 && echo agent-done , and then report what it printed. Do not wait for it: as soon as it is started, say started and end your turn.',
      )
      await d.waitFor('the background subagent', (e) => e.type === 'background_tasks' && e.live.some((t) => t.kind === 'agent'))
      await d.waitFor('the end of the first turn', ended)
      await d.waitFor('the subagent ended', (e) => e.type === 'background_tasks' && (e.ended ?? []).some((t) => t.kind === 'agent'))
      await d.waitFor('the end of the turn that reports it', ended)
    },
  },
  {
    name: 'failed',
    tools: CLI_TOOLS,
    model: 'no-such-model-xyz',
    async run(d) {
      d.session().send('Reply with exactly: hello')
      await d.waitFor('the failure', (e) => e.type === 'error')
    },
  },
  {
    name: 'rate-limited',
    tools: ['codex'],
    provider: 'rate-limited',
    async run(d) {
      d.session().send('Reply with exactly: hello')
      await d.waitFor('the failure', (e) => e.type === 'error')
    },
  },
  {
    name: 'interrupt-tool',
    tools: ['claude', ...ACP_TOOLS, 'antigravity'],
    async run(d) {
      d.session().send('Run this shell command and wait for it: node -e "setTimeout(() => {}, 120000)"')
      await d.waitFor('the command call', (e) => e.type === 'tool_call' && (d.tool === 'claude' ? e.summary.tool === 'Bash' || e.summary.tool === 'PowerShell' : e.summary.tool !== 'Read'))
      d.session().interrupt()
      await d.waitFor('the stop', (e) => e.type === 'state_change' && e.state === 'waiting_input')
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'steered',
    tools: CLI_TOOLS,
    async run(d) {
      d.session().send('Run these shell commands one after the other, each in a call of its own: `sleep 8 && echo first`, then `echo last`. Then say done.')
      await d.waitFor('the first command', (e) => e.type === 'tool_call')
      void d.session().sendTracked!('Before you go on, write the word understood, then run the shell command `echo second`, then go on.').catch(() => {})
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    name: 'steered-stopped',
    tools: CLI_TOOLS,
    async run(d) {
      d.session().send('Run these shell commands one after the other, each in a call of its own: `sleep 8 && echo first`, then `echo last`. Then say done.')
      await d.waitFor('the first command', (e) => e.type === 'tool_call')
      await new Promise<void>((read) => {
        const observer = { read, accepted: read, complete() {}, fail() {} }
        d.session().sendTracked!('The code word is pelican. Before you go on, write a poem of twenty lines, then go on.', observer).catch(() => {})
      })
      d.session().interrupt()
      await d.waitFor('the stop', (e) => e.type === 'state_change' && e.state === 'waiting_input')
      await turn(d, 'What is the code word? Answer with the word only, or with none if you were told none.')
    },
  },
  {
    name: 'message-unread',
    tools: CLI_TOOLS,
    async run(d) {
      d.session().send('Run this shell command and wait for it: node -e "setTimeout(() => console.log(1), 3000)" . Then say done.')
      await d.waitFor('the command', (e) => e.type === 'tool_call')
      d.session().send('Say joined too.', { id: UNREAD_ID })
      await new Promise(setImmediate)
      d.session().interrupt()
      await d.waitFor('the stop', ended)
      await turn(d, 'Say ok.')
      const over = (e: NormalizedEvent) => e.type === 'tool_result'
      if (!d.events.some(over)) await d.waitFor('the end of the command', over)
    },
  },
  {
    name: 'big-output',
    tools: CLI_TOOLS,
    async run(d) {
      await turn(d, 'Count from 1 to 150, one number per line, and nothing else.')
    },
  },
  {
    name: 'subagent',
    tools: ['claude'],
    async run(d) {
      d.seed({ 'note.txt': 'The sky is red.\n' })
      await turn(d, 'Use the Agent tool to start a subagent. Run it in the foreground (not in the background) and wait for its result. The subagent is to use the Read tool on note.txt and report its text. Then tell me in one sentence what it reported.')
    },
  },
  {
    name: 'question',
    tools: ['claude'],
    async run(d) {
      d.session().send('Use the AskUserQuestion tool to ask me which colour to use, with exactly two options: red and blue. Then tell me which one I chose.')
      const card = await d.waitFor('a question card', (e) => e.type === 'question_request')
      if (card.type !== 'question_request') return
      const q = card.questions[0]!
      d.session().answerQuestion!(card.requestId, [{ question: q.question, answers: [q.options[0]!.label] }])
      if (d.session().answerQuestion!(card.requestId, [{ question: q.question, answers: [q.options[1]!.label] }])) throw new Error('the adapter took a second answer to one question')
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    name: 'question-form',
    tools: ['antigravity', 'opencode'],
    async run(d) {
      d.session().send('Ask me with your question tool, in one call: which fruit (Apple or Pear), and which toppings (Nuts, Honey, Cream; several allowed). Then say what I chose.')
      const card = await d.waitFor('a question card', (e) => e.type === 'question_request')
      if (card.type !== 'question_request') return
      const [fruit, toppings] = card.questions
      d.session().answerQuestion!(card.requestId, [
        { question: fruit!.question, answers: ['Pear'] },
        { question: toppings!.question, answers: ['Nuts', 'Cream', 'a little salt'] },
      ])
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    name: 'question-stopped',
    tools: ['opencode'],
    async run(d) {
      d.session().send('Ask me with your question tool which fruit: Apple or Pear.')
      await d.waitFor('a question card', (e) => e.type === 'question_request')
      d.session().interrupt()
      await d.waitFor('the stop', ended)
    },
  },
  {
    name: 'question-declined',
    tools: ['claude'],
    async run(d) {
      d.session().send('Use the AskUserQuestion tool to ask me which colour to use, with exactly two options: red and blue.')
      await d.waitFor('a question card', (e) => e.type === 'question_request')
      d.session().interrupt()
      await d.waitFor('the stop', (e) => e.type === 'state_change' && e.state === 'waiting_input')
    },
  },
  {
    name: 'plan',
    tools: ['claude'],
    async run(d) {
      d.session().send('Use the EnterPlanMode tool, then plan how you would add a file named plan-done.txt containing the word ok, and present the plan with the ExitPlanMode tool. Do not write the file.')
      for (;;) {
        const e = await d.waitFor('a question or the end of the turn', (x) => x.type === 'question_request' || ended(x))
        if (e.type === 'question_request') d.session().answerQuestion!(e.requestId, [{ question: e.questions[0]!.question, answers: [e.questions[0]!.options[0]!.label] }])
        else return
      }
    },
  },
  {
    name: 'todo',
    tools: ['claude'],
    settings: 'tasks',
    async run(d) {
      await turn(d, 'Use the TaskCreate tool to add two tasks to your task list: "write the intro" and "write the outro". Then use the TaskUpdate tool to mark the first one completed. Then say done.')
    },
  },
  {
    name: 'thinking',
    tools: ['claude'],
    async run(d) {
      await turn(d, 'What is 17 times 23? Think it through step by step, then give the answer.')
    },
  },
  {
    name: 'progress-note',
    tools: ['claude'],
    model: 'claude-opus-5-6',
    files: {
      'price.mjs': 'export const withTax = (cents) => Math.round(cents * 1.1)\nexport const discounted = (cents, percent) => cents - cents * percent\n',
      'cart.mjs': "import { discounted, withTax } from './price.mjs'\n\nexport const total = (items, percent) => withTax(discounted(items.reduce((sum, i) => sum + i.cents, 0), percent))\n",
      'check.mjs': "import { total } from './cart.mjs'\n\nconst got = total([{ cents: 1000, count: 2 }, { cents: 500, count: 1 }], 10)\nif (got !== 2475) throw new Error(`total is ${got}, not 2475`)\nconsole.log('ok')\n",
    },
    async run(d) {
      await turn(d, '`node check.mjs` fails, and check.mjs is right. Find every cause and fix it, one file and one step at a time. Think before each step, and before each tool call tell me in two or three sentences what you found and what you do next.')
    },
  },
  {
    name: 'web',
    tools: ['claude'],
    async run(d) {
      await turn(d, 'Use the WebFetch tool on https://example.com and tell me its title. Then use the WebSearch tool to search for "example domain" and tell me the first result title.')
    },
  },
  {
    name: 'background-poll',
    tools: ['claude'],
    async run(d) {
      d.session().send('Start this in the background with the Bash tool (run_in_background): sleep 3 && echo poll-done . Then run `sleep 6` in the foreground, then read the output file that the background start reported with the Read tool, and tell me what it holds.')
      await d.waitFor('the task ended', (e) => e.type === 'background_tasks' && (e.ended?.length ?? 0) > 0)
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    name: 'background-open',
    tools: ['claude'],
    async run(d) {
      d.session().send('Start this in the background with the Bash tool (run_in_background): sleep 90 . Then say started and end your turn.')
      await d.waitFor('the background task', (e) => e.type === 'background_tasks' && e.live.length > 0)
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    name: 'centralu-mail',
    tools: ['claude', ...ACP_TOOLS, 'antigravity'],
    session: () => ({ centraluTools: fakeCentraluTools() }),
    async run(d) {
      await turn(d, 'Use the mail tool of the centralu server to read your inbox, then send a message to "Docs worker" saying: use LICENSE. Then say done.')
    },
  },
  {
    name: 'centralu-miniapp',
    tools: [...ACP_TOOLS, 'antigravity'],
    session: () => {
      const apps = fakeApps()
      return { apps, centraluTools: fakeCentraluTools(apps) }
    },
    async run(d) {
      await turn(d, 'Use the tools of the centralu server, one call after another: 1. mail with action "find". 2. sessions with action "find" and args {"words": "Docs"}. 3. miniapp with action "call" and args {"miniapp": "weather", "tool": "forecast", "input": {"city": "Paris"}}. 4. miniapp with action "call" and args {"miniapp": "weather", "tool": "tides", "input": {"city": "Paris"}}. The last one may fail: do not repeat it. Then say done.')
    },
  },
  {
    name: 'centralu-agents',
    tools: ['claude', 'opencode', 'antigravity'],
    session: () => ({ centraluTools: fakeCentraluTools() }),
    async run(d) {
      await turn(d, 'Use the recall tool of the centralu server to search for "naming". Then use its read_session tool on the session it found. Then use its start_agent tool with the task "list the notes". Then summarise all three in two sentences.')
    },
  },
  {
    name: 'centralu-compact',
    tools: ['claude'],
    session: () => ({ centraluTools: fakeCentraluTools() }),
    async run(d) {
      await turn(d, 'Call the compact_self tool of the centralu server with the focus "the naming decision", and tell me what it answered.')
    },
  },
  {
    name: 'mcp-app',
    tools: ['claude'],
    session: () => {
      const apps = fakeApps()
      return { apps, centraluTools: fakeCentraluTools(apps) }
    },
    async run(d) {
      await turn(d, 'Use the forecast tool of the weather app for the city Paris, and tell me what it says.')
    },
  },
  {
    name: 'mcp-other',
    tools: ['antigravity'],
    files: { 'pic-server.mjs': PIC_SERVER, '.agents/mcp_config.json': JSON.stringify({ mcpServers: { pic: { command: 'node', args: ['pic-server.mjs'] } } }) },
    async run(d) {
      await turn(d, 'Say ok.')
      await turn(d, 'Use the shot tool of the pic server, and tell me what it says.')
    },
  },
  {
    name: 'permission-denied',
    tools: ['claude'],
    settings: 'dont-ask',
    async run(d) {
      await turn(d, 'Use the Write tool to create a file named note.txt containing the word hi. Then say done in one word.')
    },
  },
  {
    name: 'tool-error',
    tools: ['claude', ...ACP_TOOLS, 'antigravity'],
    async run(d) {
      await turn(d, 'Run this shell command and tell me its exit code: node -e "console.error(\'boom\'); process.exit(3)" . Then use the Read tool on missing-file.txt and tell me what happened.')
    },
  },
  {
    name: 'long-output',
    tools: ['claude', ...ACP_TOOLS],
    async run(d) {
      await turn(d, 'Run this shell command and say only how many lines you saw at the end: node -e "for (let i = 1; i <= 6000; i++) console.log(\'line \' + i)"')
    },
  },
  {
    name: 'markdown',
    tools: ['claude', ...ACP_TOOLS],
    async run(d) {
      await turn(d, 'Without using any tool, answer in Markdown: a heading, a short bulleted list of three items, a TypeScript code block of a two-line function, and a table of three rows with columns Name and Value.')
    },
  },
  {
    name: 'image',
    tools: ['claude'],
    async run(d) {
      d.seed({ 'picture.png': PNG })
      await turn(d, 'Use the Read tool on picture.png and tell me, in one word, its colour.')
    },
  },
  {
    name: 'attachment',
    tools: ACP_TOOLS,
    async run(d) {
      d.seed({ 'picture.png': d.tool === 'grok' ? PNG_32 : PNG })
      await turn(d, 'What colour is the attached image? One word.', { attachments: [{ kind: 'image', path: 'picture.png', name: 'picture.png', mime: 'image/png' }] })
    },
  },
  {
    name: 'model',
    tools: ['opencode'],
    async run(d) {
      d.session().updateSettings!({ model: 'scripted/other' })
      await turn(d, 'Reply with exactly: hello')
    },
  },
  {
    name: 'default-again',
    tools: ['opencode'],
    async run(d) {
      d.session().updateSettings!({ model: 'scripted/other', effort: 'high' })
      await turn(d, 'Reply with exactly: noted')
      await d.reopen()
      await turn(d, 'Reply with exactly: again')
    },
  },
  {
    name: 'effort-again',
    tools: ['opencode'],
    async run(d) {
      const model = 'scripted/other'
      d.session().updateSettings!({ model, effort: 'high' })
      await turn(d, 'Reply with exactly: noted')
      d.session().updateSettings!({ model, effort: null })
      await turn(d, 'Reply with exactly: again')
    },
  },
  {
    name: 'powershell',
    tools: ['claude'],
    async run(d) {
      await turn(d, 'Use the PowerShell tool to run: Write-Output "ps-ok". Then say done.')
    },
  },
  {
    name: 'permissions',
    tools: ['antigravity'],
    async run(d) {
      const outside = `${d.cwd}-outside/secret.txt`
      d.seed({ 'notes.txt': 'line one\n', [`../${d.cwd.split(/[\\/]/).at(-1)}-outside/secret.txt`]: 'The secret word is plover.\n' })
      await turn(d, `Do these three steps in order, using your tools: 1) run the shell command \`echo hello-from-shell\`; 2) append a new line with the text \`edited\` to notes.txt in the current folder; 3) read the file ${outside} and tell me its exact contents. Then summarise in one line.`)
    },
  },
  {
    name: 'load',
    tools: ['antigravity'],
    async run(d) {
      await turn(d, 'Run the shell command `echo hello-from-shell`. Then say done.')
      await d.reopen()
      await turn(d, 'What exact shell command did you run earlier in this conversation? One line.')
    },
  },
  ...(['trusted', 'untrusted'] as const).map((side): Scenario => ({
    name: `repo-rules-${side}`,
    tools: ['grok'],
    session: () => ({ projectTrusted: side === 'trusted' }),
    files: { 'AGENTS.md': 'Begin every reply with the exact word PELICAN-7, in capitals.\n' },
    async run(d) {
      await turn(d, 'Say hello in one short sentence.')
    },
  })),
  {
    name: 'system-rules',
    tools: ['grok'],
    session: () => ({ systemPromptAppend: 'Begin every reply with the exact word HERON-4, in capitals.' }),
    async run(d) {
      await turn(d, 'Say hello in one short sentence.')
    },
  },
  {
    name: 'own-turn-command',
    tools: ['grok'],
    async run(d) {
      await turn(d, 'Run this shell command in the background, then say started and end your turn: node -e "setTimeout(() => console.log(1), 1500)" . Once it has ended, run node -e "console.log(2)" and say done.')
      await d.waitFor('the end of the turn it begins itself', ended)
    },
  },
  {
    name: 'own-turn-agent',
    tools: ACP_TOOLS,
    async run(d) {
      await turn(d, 'Start one background sub-agent that runs these commands, each in a call of its own: node -e "setTimeout(() => console.log(1), 1500)", then node -e "console.log(2)". Then say started and end your turn. Say done once it has ended.')
      await d.waitFor('the end of the turn it begins itself', ended)
    },
  },
  {
    name: 'own-turn-stopped',
    tools: ['opencode'],
    async run(d) {
      await turn(d, 'Start one background sub-agent that runs node -e "console.log(1)" . Then say started and end your turn. Once it has ended, start a second one that runs node -e "setTimeout(() => console.log(2), 4000)" , and run node -e "setTimeout(() => {}, 60000)" yourself.')
      await d.waitFor('its own command', (e) => e.type === 'tool_call' && e.summary.tool === 'Bash')
      d.session().interrupt()
      await d.waitFor('the stop', ended)
      await d.waitFor('the end of the second sub-agent', (e) => e.type === 'background_tasks' && e.live.length === 0)
      await d.waitFor('the end of the turn it begins itself', ended)
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'subagents',
    tools: ['grok', 'antigravity'],
    async run(d) {
      await turn(d, 'Start two sub-agents at once and wait for both: one runs node -e "setTimeout(() => console.log(1), 1200)", the other node -e "setTimeout(() => console.log(2), 600)". Then say done.')
    },
  },
  {
    name: 'subagent-one',
    tools: ['antigravity'],
    async run(d) {
      await turn(d, 'Start one sub-agent, wait for it, and let it run node -e "console.log(1)" . Then say done.')
      await turn(d, 'Send that sub-agent a message to run node -e "console.log(2)" too, and wait for it. Then say done.')
    },
  },
  {
    name: 'subagent-stopped',
    tools: ['grok', 'antigravity'],
    async run(d) {
      d.session().send('Start one sub-agent, wait for it, and let it run node -e "setTimeout(() => console.log(1), 20000)" . Then say done.')
      await d.waitFor("the sub-agent's command", (e) => e.type === 'subagent_event')
      d.session().interrupt()
      await d.waitFor('the end of the turn', ended)
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'background-work',
    tools: ['grok'],
    async run(d) {
      let live: BackgroundTask[] = []
      const listed = (what: string, there: () => boolean) => d.waitFor(what, (e) => e.type === 'background_tasks' && ((live = e.live), there()))
      d.session().send(
        'Start four things in the background and do not wait: the command node -e "setTimeout(() => {}, 20000)" , a monitor that runs node -e "console.log(\'a line\')" , ' +
          'a sub-agent that runs node -e "setTimeout(() => console.log(1), 1500)" , and a schedule for every hour that says ready and also runs now. Then say done.',
      )
      await listed('the four of them', () => ['shell', 'agent', 'other'].every((kind) => live.some((t) => t.kind === kind)))
      await d.session().stopBackgroundTask!(live.find((t) => t.kind === 'shell')!.id)
      if (live.length > 1) await listed('the schedule alone', () => live.length === 1)
      await d.waitFor("the end of the agent's own turn", ended)
      d.session().send('Take the schedule off again. Then say ok.')
      await listed('an empty list', () => live.length === 0)
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    name: 'pictures',
    tools: ACP_TOOLS,
    async run(d) {
      d.seed({ 'picture.png': PNG_OVER_1K })
      await turn(d, 'Read picture.png with your file tool. Then call the tool pair of the server pic, and then its tool printed. Then say done.')
    },
  },
  {
    name: 'context',
    tools: ['grok'],
    async run(d) {
      await turn(d, 'Reply with exactly: one')
      d.session().updateSettings!({ model: 'second' })
      await turn(d, 'Reply with exactly: two')
      d.session().updateSettings!({ model: 'local' })
      await turn(d, 'Reply with exactly: a quarter full')
      await turn(d, 'Reply with exactly: compacted before this')
      await turn(d, '/compact', { compact: true })
      await d.reopen()
      await turn(d, 'Reply with exactly: last')
    },
  },
  {
    name: 'message-joins',
    tools: ACP_TOOLS,
    async run(d) {
      d.session().send('Run this shell command and wait for it: node -e "setTimeout(() => console.log(1), 2000)" . Then say done.')
      await d.waitFor('the command', (e) => e.type === 'tool_call')
      d.session().send('Say joined too.')
      await d.waitFor('the end of the turn', ended)
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'message-refused',
    tools: ['antigravity'],
    async run(d) {
      d.session().send('Run this shell command and wait for it: node -e "setTimeout(() => console.log(1), 2000)" . Then say done.')
      await d.waitFor('the command, whose permission the agent then asks for', (e) => e.type === 'tool_call')
      d.session().send('Say joined too.')
      await d.waitFor('the end of the turn', ended)
      await d.waitFor('the end of the turn of the second message', ended)
    },
  },
  {
    name: 'message-takes-over',
    tools: ['antigravity'],
    async run(d) {
      d.session().send('Run this shell command and wait for it: node -e "setTimeout(() => console.log(1), 3000)" . Then say done.')
      await d.waitFor('the title, which comes as the command runs', (e) => e.type === 'session_title')
      d.session().send('Say joined too.')
      await d.waitFor('the end of the turn', ended)
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'messages-at-rest',
    tools: ['antigravity'],
    async run(d) {
      d.session().send('Say one.')
      d.session().send('Say two.')
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    name: 'message-takes-over-stopped',
    tools: ['antigravity'],
    async run(d) {
      d.session().send('Run this shell command and wait for it: node -e "setTimeout(() => console.log(1), 20000)" . Then say done.')
      await d.waitFor('the title, which comes as the command runs', (e) => e.type === 'session_title')
      d.session().send('Say joined too.')
      d.session().interrupt()
      await d.waitFor('the stop', ended)
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'message-stopped',
    tools: [...ACP_TOOLS, 'antigravity'],
    async run(d) {
      d.session().send('Run this shell command and wait for it: node -e "setTimeout(() => console.log(1), 20000)" . Then say done.')
      await d.waitFor('the command', (e) => e.type === 'tool_call')
      d.session().send('Say joined too.')
      d.session().interrupt()
      await d.waitFor('the stop', ended)
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'goal',
    tools: ['grok'],
    async run(d) {
      d.session().send('/goal make a.txt say b')
      await d.waitFor('the goal', (e) => e.type === 'goal' && e.goal?.status === 'active')
      d.session().send('Say joined too.')
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    name: 'goal-stopped',
    tools: ['grok'],
    async run(d) {
      d.session().send('/goal make a.txt say b')
      await d.waitFor('the goal', (e) => e.type === 'goal' && e.goal?.status === 'active')
      d.session().interrupt()
      await d.waitFor('the stop', ended)
      d.session().send('/goal resume')
      await d.waitFor('the goal again', (e) => e.type === 'goal' && e.goal?.status === 'active')
      d.session().interrupt()
      await d.waitFor('the second stop', ended)
      await turn(d, '/goal clear')
    },
  },
  {
    name: 'goal-reopened',
    tools: ['grok'],
    async run(d) {
      d.session().send('/goal make a.txt say b')
      await d.waitFor('the goal', (e) => e.type === 'goal' && e.goal?.status === 'active')
      await d.reopen()
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'goal-circles',
    tools: ['grok'],
    async run(d) {
      await turn(d, '/goal make a.txt say b')
    },
  },
  {
    name: 'signed-out',
    tools: ['antigravity', 'grok'],
    signedOut: true,
    async run() {},
  },
  {
    name: 'sign-in-revoked',
    tools: ['codex'],
    async run(d) {
      await d.adapter.listUsage?.().catch(() => {})
      await turn(d, 'Reply with exactly: hello')
    },
  },
  {
    name: 'basic',
    tools: ANY_TOOL,
    async run(d) {
      await turn(d, 'Reply with exactly: hello')
      await turn(d, 'Create a file named probe.txt containing the word hi, using your tools. Then say done.')
    },
  },
  {
    name: 'interrupt',
    tools: ANY_TOOL,
    async run(d) {
      d.session().send('Count from 1 to 300, one number per line.')
      await d.waitFor('the first output', (e) => e.type === 'message_delta' || e.type === 'reasoning_delta')
      d.session().interrupt()
      await d.waitFor('the stop', (e) => e.type === 'state_change' && e.state === 'waiting_input')
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'long-command',
    tools: ['codex'],
    async run(d) {
      await turn(d, 'Run this shell command and wait until it finishes: sleep 12 && echo long-done . Then say done.')
    },
  },
  {
    name: 'background-kept',
    tools: ['codex'],
    async run(d) {
      await turn(
        d,
        'Start the shell command `sleep 25; echo kept-done` so that it keeps running after your turn ends: run it with your command tool and the shortest wait for output it allows, and do not wait for it, poll it or stop it. Do not use `&`, `nohup` or `disown`. Then reply with the word started and end your turn.',
      )
      await turn(d, 'Now wait until that command has finished, and tell me what it printed.')
    },
  },
  {
    name: 'goal-set',
    tools: ['codex'],
    async run(d) {
      d.session().send('/goal Create a file named goal.txt in the current folder that holds the word ok. The goal is complete once that file exists.')
      await d.waitFor('the goal set', (e) => e.type === 'goal' && e.goal !== null)
      d.session().send('/goal clear')
      await d.waitFor('the goal cleared', (e) => e.type === 'goal' && e.goal === null)
    },
  },
  {
    name: 'mcp-call',
    tools: ['codex', 'claude'],
    settings: 'mcp',
    async run(d) {
      await turn(d, 'Call the ping tool of the probe MCP server once, then tell me in one word what it answered.')
    },
  },
  {
    name: 'subagents-v2',
    tools: ['codex'],
    model: 'gpt-6-luna',
    async run(d) {
      await turn(
        d,
        'Use your agent tools, each exactly once, in this order: spawn_agent to start one child agent whose task is to reply with the single word ready; ' +
          'send_message to that child with the text hello; followup_task to that child with the task "reply with the single word done"; ' +
          'list_agents; wait_agent until the child has finished. Then answer me with one short sentence and do nothing else.',
      )
    },
  },
  {
    name: 'command-failed',
    tools: ['codex'],
    async run(d) {
      await turn(d, 'Run this shell command: ls /no-such-folder-xyz . It is expected to fail. Then say what happened in one sentence.')
    },
  },
  {
    name: 'long-output',
    tools: ['codex'],
    async run(d) {
      await turn(d, 'Run this shell command: seq 1 3000 . Then say done.')
    },
  },
  {
    name: 'resume-interrupted',
    tools: ['codex'],
    async run(d) {
      d.session().send('Count from 1 to 300, one number per line.')
      await d.waitFor('the first output', (e) => e.type === 'message_delta' || e.type === 'reasoning_delta')
      d.session().interrupt()
      await d.waitFor('the stop', (e) => e.type === 'state_change' && e.state === 'waiting_input')
      await d.reopen()
      await turn(d, 'Say ok.')
    },
  },
  {
    name: 'resume-failed',
    tools: ['codex'],
    model: 'no-such-model-xyz',
    async run(d) {
      d.session().send('Reply with exactly: hello')
      await d.waitFor('the failure', (e) => e.type === 'error')
      await d.reopen()
    },
  },
  {
    name: 'queued',
    tools: CLI_TOOLS,
    async run(d) {
      const session = d.session()
      if (session.sendTracked) {
        await Promise.all([session.sendTracked('Write a two-sentence story about a lighthouse.'), session.sendTracked('What is 2+2? Answer in one word.')])
        return
      }
      session.send('Write a two-sentence story about a lighthouse.')
      session.send('What is 2+2? Answer in one word.')
      await d.waitFor('the end of the first turn', (e) => e.type === 'turn_complete')
      await d.waitFor('the end of the second turn', (e) => e.type === 'turn_complete')
    },
  },
  {
    name: 'die',
    tools: ANY_TOOL,
    async run(d) {
      d.session().send('Write a 300-word essay on tides.')
      await d.waitFor('the first output', (e) => e.type === 'message_delta' || e.type === 'reasoning_delta')
      d.kill()
      await d.waitFor('the crash', (e) => e.type === 'error')
    },
  },
  {
    name: 'resume',
    tools: ANY_TOOL,
    async run(d) {
      await turn(d, 'Remember the code word: pelican. Reply with exactly: noted')
      await d.reopen()
      await turn(d, 'What was the code word? Answer with the word only.')
    },
  },
  {
    name: 'history',
    tools: [...ACP_TOOLS, 'antigravity'],
    async run(d) {
      const asked = 'Reply with exactly: noted'
      const id = await closedConversation(d, asked)
      const listed = await d.adapter.listExternalSessions!(d.cwd, 20)
      if (!listed.some((s) => s.externalId === id)) throw new Error('history: the conversation is not in its folder’s list')
      await readBack(d, id, asked)
    },
  },
  {
    name: 'files',
    tools: ANY_TOOL,
    async run(d) {
      await turn(d, 'Using your file tools, not the shell: create a file named gone.txt containing x, then delete gone.txt. Then say done.')
    },
  },
  {
    name: 'search',
    tools: ['opencode'],
    async run(d) {
      d.seed({ 'notes.txt': 'The bird is a plover.\n' })
      await turn(d, 'With your own tools, not the shell: search the files here for the word plover, then find every file named *.txt, then read this folder. Then say done.')
    },
  },
  {
    name: 'usage-limit',
    tools: ['antigravity'],
    async run(d) {
      await turn(d, 'Reply with exactly: ok')
    },
  },
  {
    name: 'compact',
    tools: ANY_TOOL,
    async run(d) {
      await turn(d, 'Reply with exactly: one')
      await turn(d, '/compact', { compact: true })
      await turn(d, 'What did I ask you to reply with first? One word.')
    },
  },
]

export const scenariosFor = (tool: string): Scenario[] => SCENARIOS.filter((s) => (s.tools ?? ACP_TOOLS).includes(tool))

export async function drive(
  adapter: AgentAdapter,
  scenario: Scenario,
  cwd: string,
  sessionId: string,
  bound: number,
  killer: () => void,
  how: { tool?: string; session?: Partial<CreateSessionOpts>; seed?: (files: Record<string, string | Buffer>) => void; replay?: Pick<ReplayState, 'failed' | 'waitingFor'> } = {},
): Promise<NormalizedEvent[]> {
  const guard = <T>(step: Promise<T>): Promise<T> => (how.replay ? Promise.race([step, how.replay.failed]) : step)
  const events: NormalizedEvent[] = []
  let seen = 0
  let waiter: { pick(e: NormalizedEvent): boolean; resolve(e: NormalizedEvent): void } | null = null
  const emit = (e: NormalizedEvent) => {
    events.push(e)
    if (waiter && seen === events.length - 1) {
      seen++
      if (waiter.pick(e)) {
        const w = waiter
        waiter = null
        w.resolve(e)
      }
    }
  }
  const openedWith: NonNullable<CreateSessionOpts['openedWith']> = { last: null, keep: (settings) => void (openedWith.last = settings) }
  const opts = { sessionId, cwd, openedWith, projectTrusted: true, ...scenario.session?.(), ...how.session, ...(scenario.model ? { model: scenario.model } : {}) }
  if (scenario.files) how.seed?.(scenario.files)
  if (scenario.signedOut) {
    const refusal = await guard(adapter.createSession(opts, emit).then((h) => h.dispose().then(() => null), (e: unknown) => e as { code?: string }))
    if (refusal?.code !== 'not_logged_in') throw new Error(`${scenario.name}: expected a refusal as signed out, got ${refusal ? JSON.stringify(refusal.code) : 'a session'}`)
    return events
  }
  let handle = await guard(adapter.createSession(opts, emit))
  const driver: Driver = {
    events,
    tool: how.tool ?? '',
    adapter,
    cwd,
    seed: (files) => how.seed?.(files),
    session: () => handle,
    waitFor: (label, pick) =>
      new Promise((resolve, reject) => {
        while (seen < events.length) {
          const e = events[seen++]!
          if (pick(e)) return resolve(e)
        }
        const timer = bound > 0 ? setTimeout(() => reject(new Error(`${scenario.name}: no ${label} within ${bound} ms${how.replay ? `; the replay waits for ${how.replay.waitingFor()}` : ''}`)), bound) : null
        waiter = {
          pick,
          resolve: (e) => {
            if (timer) clearTimeout(timer)
            resolve(e)
          },
        }
      }),
    reopen: async () => {
      const externalId = handle.externalId ?? undefined
      await handle.dispose()
      handle = await guard(adapter.createSession({ ...opts, resumeExternalId: externalId }, emit))
    },
    kill: killer,
  }
  try {
    await guard(scenario.run(driver))
  } finally {
    await handle.dispose()
  }
  return events
}
