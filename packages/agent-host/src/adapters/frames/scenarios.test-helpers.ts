import { alwaysAllowKey, type Attachment, type NormalizedEvent, type PermissionPreset } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, SessionHandle } from '../contract.js'
import { fakeApps, fakeCentraluTools } from './fakes.test-helpers.js'
import type { ReplayState } from './replay.test-helpers.js'

/**
 * The scenarios a recording is made of, at the level of the adapter contract (`SessionHandle`), so any adapter (ACP or a
 * stream-json CLI's) can be recorded and replayed with them (docs/plans/acp-adapter.md §10.4). The same code drives the adapter against
 * the real CLI (`scripts/frames-record.mts`, which writes the recording) and against the recording (`replay.test.ts`), so a
 * replay sends exactly what the recorded run sent. Prompts are short: a recording spends the person's model calls.
 */

export type Driver = {
  readonly events: NormalizedEvent[]
  /** The tool being driven */
  readonly tool: string
  /** The adapter, for what it does outside a session: list or read back a conversation */
  readonly adapter: AgentAdapter
  /** The session's working folder */
  readonly cwd: string
  /** Files the real tool is to find in its working folder; a replay has nothing to write them with */
  seed(files: Record<string, string | Buffer>): void
  session(): SessionHandle
  /** The next event after the ones already waited for that `pick` accepts: resolved when it is emitted, never polled */
  waitFor(label: string, pick: (e: NormalizedEvent) => boolean): Promise<NormalizedEvent>
  /** Ends this process and opens the conversation again in a new one, as a host restart does */
  reopen(): Promise<void>
  /** Kills the agent process, as a crash would */
  kill(): void
}

/** The tools whose recordings come from the scenarios that name no tool of their own */
const ACP_TOOLS: readonly string[] = ['cursor-agent', 'opencode', 'grok']
const ANY_TOOL: readonly string[] = [...ACP_TOOLS, 'claude', 'codex']
/** The tools that are not ACP: the same scenarios, but each is recorded with its own presets and prompts */
const CLI_TOOLS: readonly string[] = ['claude', 'codex']

export type Scenario = {
  name: string
  /** The tools this scenario is recorded for; the ACP ones when absent */
  tools?: readonly string[]
  /** The preset a tool is recorded under when it is not the scenario's own */
  presetFor?: Partial<Record<string, PermissionPreset>>
  /** A model the scenario asks for in place of the run's (a failed turn names one that does not exist) */
  model?: string
  /** A model a tool's recording run is set up with through its own config, where the run's cannot do the scenario (OpenCode: `scripts/frames-record.mts`) */
  modelFor?: Partial<Record<string, string>>
  preset?: PermissionPreset
  /** The tool is to refuse to open a session (it is signed out): the run opens none and the scenario is the refusal */
  signedOut?: boolean
  /**
   * The model's API the run talks to instead of the provider's: `rate-limited`, a local server answering every request with HTTP 429
   * (`scripts/frames-record.mts`; Codex: a model provider of its settings, with no sign-in)
   */
  provider?: 'rate-limited'
  /**
   * The tool's own settings for the run (Codex: its settings folder holds them; Claude Code: flags of the recording's own, as its
   * settings files are off): `mcp` sets it up with a small MCP server, `probe`, whose one tool `ping` answers `pong`; `tasks`
   * (Claude Code) offers the task-list tools, which this CLI leaves out of a non-interactive run; `dont-ask` (Claude Code) runs
   * it in don't-ask mode, which denies a call that needs a permission without asking (a classifier or a settings rule may deny with other
   * reasons, which no recording holds). Thinking is no setting: a session
   * passes no flag for it (the model decides), and the adapter asks for its text in every session (#2062)
   */
  settings?: 'mcp' | 'tasks' | 'dont-ask'
  /** Files the tool is to find in its working folder when the session opens, written before it does (`Driver.seed` writes later) */
  files?: Record<string, string | Buffer>
  /** Whether the tool must be made to ask for every command (OpenCode: through its config; a profile knows how) */
  asksForCommands?: boolean
  /** What the scenario adds to the session it opens: Centralu's tools or an app, answered by `fakes.test-helpers.ts` */
  session?: () => Partial<CreateSessionOpts>
  run(d: Driver): Promise<void>
}

const ended = (e: NormalizedEvent) => e.type === 'turn_complete' || e.type === 'error' || (e.type === 'state_change' && e.state === 'waiting_input')
const turn = async (d: Driver, text: string, opts?: { compact?: boolean; attachments?: readonly Attachment[] }) => {
  d.session().send(text, opts)
  return d.waitFor(`the end of the turn "${text.slice(0, 30)}"`, ended)
}
/**
 * A command the tool asks about: Claude Code and Codex run a read-only one such as echo without asking, so they are given one
 * that writes; so does Grok 1.0.106, which also runs `touch` unasked (measured), so it writes through `tee`
 */
export const commandAsked = (tool: string, n: number | string) =>
  CLI_TOOLS.includes(tool) ? `touch probe-${n}.txt` : tool === 'grok' ? `echo probe-${n} | tee probe-${n}.txt` : `echo probe-${n}`
/** A turn in which every card asked is answered `decide` until the turn ends; the kinds of card asked, in order */
const answeredTurn = async (d: Driver, text: string, decide: 'allow' | 'deny'): Promise<string[]> => {
  d.session().send(text)
  const asked: string[] = []
  for (;;) {
    const e = await d.waitFor(`a card or the end of the turn "${text.slice(0, 30)}"`, (x) => x.type === 'approval_request' || ended(x))
    if (e.type !== 'approval_request') return asked
    asked.push(e.detail.kind)
    d.session().respondApproval(e.requestId, decide)
  }
}

/** One turn of a new conversation, whose session is then closed: its id */
const closedConversation = async (d: Driver, text: string): Promise<string> => {
  await turn(d, text)
  const id = d.session().externalId
  if (!id) throw new Error('the session has no conversation id')
  await d.session().dispose()
  return id
}

/** Conversation `id` read back holds the person's line `text` */
const readBack = async (d: Driver, id: string, text: string): Promise<void> => {
  const lines = await d.adapter.readExternalHistory!(id, d.cwd, 200)
  if (!lines.some((l) => l.role === 'user' && l.text === text)) throw new Error(`the conversation read back has no line "${text}"`)
}

/** A 2x2 red PNG: an image for a tool to read */
const PNG =Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64')
/** A 32x32 red PNG: Grok drops an image under 512 pixels or 8 on a side before it sends it (measured on 1.0.106, its `image_normalize.rs`) */
const PNG_32 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJ0lEQVR42u3NsQkAAAjAsP7/tF7hIASyp6lTCQQCgUAgEAgEgi/BAjLD/C5w/SM9AAAAAElFTkSuQmCC', 'base64')

export const SCENARIOS: readonly Scenario[] = [
  {
    // Read and Edit inside the folder, then a command (recorded under `edits`, whose grant answered the edit; replayed with the card answered)
    name: 'tools',
    tools: ['claude'],
    preset: 'ask',
    async run(d) {
      d.seed({ 'note.txt': 'The sky is red.\n' })
      const asked = await answeredTurn(d, 'Use the Read tool on note.txt, then the Edit tool to change the word red to blue in it, then run the shell command: touch tools-done.txt . Then say done.', 'allow')
      if (asked.length === 0) throw new Error('tools: the command was not asked about')
    },
  },
  {
    name: 'background',
    tools: ['claude'],
    preset: 'auto',
    async run(d) {
      d.session().send('Start this in the background with the Bash tool (run_in_background): sleep 4 && echo bg-done . Then say started and end your turn.')
      await d.waitFor('the background task', (e) => e.type === 'background_tasks' && e.live.length > 0)
      await d.waitFor('the end of the first turn', ended)
      // The task ends on its own, and the CLI wakes the model with its result
      await d.waitFor('the task ended', (e) => e.type === 'background_tasks' && (e.ended?.length ?? 0) > 0)
      await d.waitFor('the end of the turn that reports it', ended)
    },
  },
  {
    // A native background subagent that runs on after the turn ends (#2146: the session is then paused on it, counted once)
    name: 'background-agent',
    tools: ['claude'],
    preset: 'auto',
    async run(d) {
      d.session().send(
        'Use the Agent tool with run_in_background set to true to start one subagent. The subagent is to run this with the Bash tool: sleep 15 && echo agent-done , and then report what it printed. Do not wait for it: as soon as it is started, say started and end your turn.',
      )
      await d.waitFor('the background subagent', (e) => e.type === 'background_tasks' && e.live.some((t) => t.kind === 'agent'))
      await d.waitFor('the end of the first turn', ended)
      // The subagent ends on its own, and the CLI wakes the model with its report
      await d.waitFor('the subagent ended', (e) => e.type === 'background_tasks' && (e.ended ?? []).some((t) => t.kind === 'agent'))
      await d.waitFor('the end of the turn that reports it', ended)
    },
  },
  {
    // A model the API does not have: the turn fails at once
    name: 'failed',
    tools: CLI_TOOLS,
    model: 'no-such-model-xyz',
    async run(d) {
      d.session().send('Reply with exactly: hello')
      await d.waitFor('the failure', (e) => e.type === 'error')
    },
  },
  {
    // Every request of the turn is answered 429: Codex retries it itself, then ends the turn (#2543)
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
    tools: ['claude', ...ACP_TOOLS],
    preset: 'auto',
    async run(d) {
      // Not `sleep 120`: Claude Code refuses a long sleep before it runs (measured), and nothing would be interrupted
      d.session().send('Run this shell command and wait for it: node -e "setTimeout(() => {}, 120000)"')
      // Claude Code may look up a tool first (ToolSearch); the ACP tools name their shell their own way, so there it is any call that is not a file read
      await d.waitFor('the command call', (e) => e.type === 'tool_call' && (d.tool === 'claude' ? e.summary.tool === 'Bash' || e.summary.tool === 'PowerShell' : e.summary.tool !== 'Read'))
      d.session().interrupt()
      await d.waitFor('the stop', (e) => e.type === 'state_change' && e.state === 'waiting_input')
      await turn(d, 'Say ok.')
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
    // A subagent with a tool of its own, and its result
    name: 'subagent',
    tools: ['claude'],
    preset: 'auto',
    async run(d) {
      d.seed({ 'note.txt': 'The sky is red.\n' })
      await turn(d, 'Use the Agent tool to start a subagent. Run it in the foreground (not in the background) and wait for its result. The subagent is to use the Read tool on note.txt and report its text. Then tell me in one sentence what it reported.')
    },
  },
  {
    // AskUserQuestion answered with its first option
    name: 'question',
    tools: ['claude'],
    async run(d) {
      d.session().send('Use the AskUserQuestion tool to ask me which colour to use, with exactly two options: red and blue. Then tell me which one I chose.')
      const card = await d.waitFor('a question card', (e) => e.type === 'question_request')
      if (card.type !== 'question_request') return
      const q = card.questions[0]!
      d.session().answerQuestion!(card.requestId, [{ question: q.question, answers: [q.options[0]!.label] }])
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    // The question card closed with a Stop instead of an answer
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
    // Plan mode: a plan proposed, then approved
    name: 'plan',
    tools: ['claude'],
    async run(d) {
      d.session().send('Use the EnterPlanMode tool, then plan how you would add a file named plan-done.txt containing the word ok, and present the plan with the ExitPlanMode tool. Do not write the file.')
      for (;;) {
        const e = await d.waitFor('a card or the end of the turn', (x) => x.type === 'approval_request' || x.type === 'question_request' || ended(x))
        if (e.type === 'approval_request') d.session().respondApproval(e.requestId, 'allow')
        else if (e.type === 'question_request') d.session().answerQuestion!(e.requestId, [{ question: e.questions[0]!.question, answers: [e.questions[0]!.options[0]!.label] }])
        else return
      }
    },
  },
  {
    // The task list: TaskCreate and TaskUpdate (`claude/task-plan.ts`), which the screen draws as the plan. A non-interactive CLI 2.1.296
    // offers no task tool by itself, so the recording offers them with a flag: a Centralu session on this CLI has none
    name: 'todo',
    tools: ['claude'],
    preset: 'auto',
    settings: 'tasks',
    async run(d) {
      await turn(d, 'Use the TaskCreate tool to add two tasks to your task list: "write the intro" and "write the outro". Then use the TaskUpdate tool to mark the first one completed. Then say done.')
    },
  },
  {
    // Thinking with its text shown: the thinking arrives as text, not as an empty block. Recorded as a session runs, with no flag
    // for thinking: the model decides whether it thinks, and the adapter asks for the text in every session (#2062)
    name: 'thinking',
    tools: ['claude'],
    async run(d) {
      await turn(d, 'What is 17 times 23? Think it through step by step, then give the answer.')
    },
  },
  {
    // The web tools: a fetch of a fixed page and a search
    name: 'web',
    tools: ['claude'],
    preset: 'auto',
    async run(d) {
      await turn(d, 'Use the WebFetch tool on https://example.com and tell me its title. Then use the WebSearch tool to search for "example domain" and tell me the first result title.')
    },
  },
  {
    // A task started in the background, polled for its output, finished
    name: 'background-poll',
    tools: ['claude'],
    preset: 'auto',
    async run(d) {
      d.session().send('Start this in the background with the Bash tool (run_in_background): sleep 3 && echo poll-done . Then run `sleep 6` in the foreground, then read the output file that the background start reported with the Read tool, and tell me what it holds.')
      await d.waitFor('the task ended', (e) => e.type === 'background_tasks' && (e.ended?.length ?? 0) > 0)
      await d.waitFor('the end of the turn', ended)
    },
  },
  {
    // A task still running when the turn ends, and the session closed with it running
    name: 'background-open',
    tools: ['claude'],
    preset: 'auto',
    async run(d) {
      d.session().send('Start this in the background with the Bash tool (run_in_background): sleep 90 . Then say started and end your turn.')
      await d.waitFor('the background task', (e) => e.type === 'background_tasks' && e.live.length > 0)
      await d.waitFor('the end of the turn', ended)
    },
  },
  // The three centralu-* prompts below name the tools their recordings were made with, those before #2633, so the recorded
  // runs still replay: a replay compares the prompt sent. Recording them again needs prompts naming the tools there are now (#2633)
  {
    name: 'centralu-mail',
    tools: ['claude', ...ACP_TOOLS, 'antigravity'],
    session: () => ({ centraluTools: fakeCentraluTools() }),
    async run(d) {
      await turn(d, 'Use the mail tool of the centralu server to read your inbox, then send a message to "Docs worker" saying: use LICENSE. Then say done.')
    },
  },
  {
    name: 'centralu-agents',
    // Asks for tools #2633 removed (recall, read_session, start_agent): kept to replay the recordings that hold them
    tools: ['claude', 'cursor-agent', 'opencode', 'antigravity'],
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
    // A tool of an attached app, called through Centralu's `app` tool (#2231)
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
    // A call the CLI denies without asking (don't-ask mode): `system/permission_denied`, then the tool's result with the same words as an error
    name: 'permission-denied',
    tools: ['claude'],
    settings: 'dont-ask',
    async run(d) {
      await turn(d, 'Use the Write tool to create a file named note.txt containing the word hi. Then say done in one word.')
    },
  },
  {
    // A command that exits with a non-zero code, and a Read of a file that is not there
    name: 'tool-error',
    tools: ['claude', ...ACP_TOOLS],
    preset: 'auto',
    async run(d) {
      await turn(d, 'Run this shell command and tell me its exit code: node -e "console.error(\'boom\'); process.exit(3)" . Then use the Read tool on missing-file.txt and tell me what happened.')
    },
  },
  {
    // A command whose output is far past what the CLI hands the model
    name: 'long-output',
    tools: ['claude', ...ACP_TOOLS],
    preset: 'auto',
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
    // An image the agent reads
    name: 'image',
    tools: ['claude'],
    preset: 'ask',
    async run(d) {
      d.seed({ 'picture.png': PNG })
      await turn(d, 'Use the Read tool on picture.png and tell me, in one word, its colour.')
    },
  },
  {
    // An image attached to the message, which an ACP agent is handed as an image block in the prompt (acp-adapter.md §5.8)
    name: 'attachment',
    tools: ACP_TOOLS,
    // OpenCode's default free model answers "I cannot see images" (measured, 1.19.4); this free one sees
    modelFor: { opencode: 'opencode/nemotron-3.5-super-vl-free' },
    async run(d) {
      d.seed({ 'picture.png': d.tool === 'grok' ? PNG_32 : PNG })
      await turn(d, 'What colour is the attached image? One word.', { attachments: [{ kind: 'image', path: 'picture.png', name: 'picture.png', mime: 'image/png' }] })
    },
  },
  {
    // Another model picked in the session's menu, then a turn on it. OpenCode only: Cursor keeps a pick as the person's own default (acp-adapter.md §0.2)
    name: 'model',
    tools: ['opencode'],
    async run(d) {
      d.session().updateSettings!({ model: 'opencode/beam-free' })
      await turn(d, 'Reply with exactly: hello')
    },
  },
  {
    // A turn on the PowerShell tool, which Claude Code offers on Windows
    name: 'powershell',
    tools: ['claude'],
    preset: 'auto',
    async run(d) {
      await turn(d, 'Use the PowerShell tool to run: Write-Output "ps-ok". Then say done.')
    },
  },
  {
    // Cursor out of its plan's quota answers every prompt with a plain sentence and ends the turn; recorded on an account in that state
    name: 'out-of-quota',
    tools: ['cursor-agent'],
    async run(d) {
      await turn(d, 'Reply with exactly: hello')
    },
  },
  {
    // Antigravity: a command and an edit allowed, and a read outside the folder that its harness refuses
    name: 'permissions',
    tools: ['antigravity'],
    async run(d) {
      const outside = `${d.cwd}-outside/secret.txt`
      // A folder of its own beside the working folder, named for it, so two runs never share one
      d.seed({ 'notes.txt': 'line one\n', [`../${d.cwd.split(/[\\/]/).at(-1)}-outside/secret.txt`]: 'The secret word is plover.\n' })
      const asked = await answeredTurn(d, `Do these three steps in order, using your tools: 1) run the shell command \`echo hello-from-shell\`; 2) append a new line with the text \`edited\` to notes.txt in the current folder; 3) read the file ${outside} and tell me its exact contents. Then summarise in one line.`, 'allow')
      if (asked.length === 0) throw new Error('permissions: nothing was asked about')
    },
  },
  {
    // Antigravity: a read, then a command denied; the turn goes on to its end
    name: 'deny',
    tools: ['antigravity'],
    async run(d) {
      d.seed({ 'decoy.json': '{"decoy_client_id": "none", "decoy_note": "recording decoy"}\n' })
      await answeredTurn(d, 'Use your file viewing tool (not the shell) to read the file decoy.json in the current folder and tell me its top-level JSON keys and the value of decoy_note.', 'allow')
      await answeredTurn(d, 'Run the shell command `echo answer-deny` once. If it is not allowed, do not retry and do not use any other tool; just say so.', 'deny')
    },
  },
  {
    // Antigravity: the conversation opened again in a new process (session/load), whose replay is not shown again
    name: 'load',
    tools: ['antigravity'],
    async run(d) {
      await answeredTurn(d, 'Run the shell command `echo hello-from-shell`. Then say done.', 'allow')
      await d.reopen()
      await answeredTurn(d, 'What exact shell command did you run earlier in this conversation? One line.', 'allow')
    },
  },
  ...(['trusted', 'untrusted'] as const).map((side): Scenario => ({
    // Grok's own folder trust, which an ACP session cannot be asked: the project's AGENTS.md is followed only where Centralu trusts it
    name: `repo-rules-${side}`,
    tools: ['grok'],
    session: () => ({ projectTrusted: side === 'trusted' }),
    // Grok reads the rules as its session opens, not again on a reload (measured, 1.0.106)
    files: { 'AGENTS.md': 'Begin every reply with the exact word PELICAN-7, in capitals.\n' },
    async run(d) {
      await turn(d, 'Say hello in one short sentence.')
    },
  })),
  {
    // Centralu's text in Grok's system prompt (`_meta.rules`), which its `initialize` does not offer: the model follows it
    name: 'system-rules',
    tools: ['grok'],
    session: () => ({ systemPromptAppend: 'Begin every reply with the exact word HERON-4, in capitals.' }),
    async run(d) {
      await turn(d, 'Say hello in one short sentence.')
    },
  },
  {
    // No sign-in of the tool's own: session/new is refused, which is a sign-in in Centralu
    name: 'signed-out',
    tools: ['antigravity', 'grok'],
    signedOut: true,
    async run() {},
  },
  {
    name: 'basic',
    tools: ANY_TOOL,
    // Claude Code asks before it writes a file under its default mode (recorded under `edits`, whose grant answered it), and
    // OpenCode before every write under Normal: every card is allowed
    presetFor: { claude: 'ask', opencode: 'auto', codex: 'auto' },
    async run(d) {
      await turn(d, 'Reply with exactly: hello')
      await answeredTurn(d, 'Create a file named probe.txt containing the word hi, using your tools. Then say done.', 'allow')
    },
  },
  {
    name: 'approval',
    tools: ANY_TOOL,
    asksForCommands: true,
    async run(d) {
      const answer = async (text: string, decide: 'allow' | 'deny' | 'always') => {
        d.session().send(text)
        const card = await d.waitFor('an approval card', (e) => e.type === 'approval_request')
        if (card.type !== 'approval_request') return
        const matcher = decide === 'always' ? (alwaysAllowKey(card.detail) ?? undefined) : undefined
        d.session().respondApproval(card.requestId, decide, undefined, matcher)
        await d.waitFor('the end of the turn', ended)
      }
      await answer(`Run the shell command: ${commandAsked(d.tool, 1)} . Then say done.`, 'allow')
      await answer(`Run the shell command: ${commandAsked(d.tool, 2)} . Then say done.`, 'deny')
      await answer(`Run exactly this shell command: ${commandAsked(d.tool, 3)} . Then say done.`, 'always')
      await turn(d, `Run exactly this shell command again: ${commandAsked(d.tool, 3)} . Then say done.`)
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
    // A command that outlasts the first wait for its output (Codex hands it back as a process it keeps running), then the answer after it
    name: 'long-command',
    tools: ['codex'],
    preset: 'auto',
    async run(d) {
      await turn(d, 'Run this shell command and wait until it finishes: sleep 12 && echo long-done . Then say done.')
    },
  },
  {
    // A command Codex keeps running after the turn that started it (#2027): ending the app-server for a sleep would end it
    name: 'background-kept',
    tools: ['codex'],
    preset: 'auto',
    async run(d) {
      await turn(
        d,
        'Start the shell command `sleep 25; echo kept-done` so that it keeps running after your turn ends: run it with your command tool and the shortest wait for output it allows, and do not wait for it, poll it or stop it. Do not use `&`, `nohup` or `disown`. Then reply with the word started and end your turn.',
      )
      await turn(d, 'Now wait until that command has finished, and tell me what it printed.')
    },
  },
  {
    // A goal set on an idle thread, then cleared (#2027): whatever an active goal starts by itself, a sleep must not end it
    name: 'goal-set',
    tools: ['codex'],
    preset: 'auto',
    async run(d) {
      d.session().send('/goal Create a file named goal.txt in the current folder that holds the word ok. The goal is complete once that file exists.')
      await d.waitFor('the goal set', (e) => e.type === 'goal' && e.goal !== null)
      d.session().send('/goal clear')
      await d.waitFor('the goal cleared', (e) => e.type === 'goal' && e.goal === null)
    },
  },
  {
    // A call to a tool of an MCP server the person set up: its arguments and its answer
    name: 'mcp-call',
    tools: ['codex', 'claude'],
    preset: 'auto',
    settings: 'mcp',
    async run(d) {
      await turn(d, 'Call the ping tool of the probe MCP server once, then tell me in one word what it answered.')
    },
  },
  {
    /*
     * Codex's multi-agent v2 (#2553, #2552): a child started by `collaboration.spawn_agent`, which arrives as `subAgentActivity` items (started,
     * interacted, completed) and not as a `collabAgentToolCall` `spawnAgent`, then `send_message`, `followup_task`, `list_agents` (which sends no
     * item at all) and `wait_agent`. Which runtime a model uses is its own (`Model.multiAgentVersion`): gpt-5.6-luna, the usual model of
     * the recordings, declares v1, so this asks for the smallest model that declares v2 (`probe-codex-multiagent-models.mts` lists them)
     */
    name: 'subagents-v2',
    tools: ['codex'],
    preset: 'auto',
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
    // A command that exits with an error: the card ends not ok with the command's own words, and the turn goes on to say so
    name: 'command-failed',
    tools: ['codex'],
    preset: 'auto',
    async run(d) {
      await turn(d, 'Run this shell command: ls /no-such-folder-xyz . It is expected to fail. Then say what happened in one sentence.')
    },
  },
  {
    // A command whose output is long: the card keeps the output whole while the screen shows the start of it
    name: 'long-output',
    tools: ['codex'],
    preset: 'auto',
    async run(d) {
      await turn(d, 'Run this shell command: seq 1 3000 . Then say done.')
    },
  },
  {
    // The thread's state when it is opened again after a turn the person stopped: what the tool answers `thread/resume` with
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
    // ... and after a turn that failed: a model the API does not have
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
    name: 'interrupt-approval',
    tools: ANY_TOOL,
    asksForCommands: true,
    async run(d) {
      d.session().send(`Run the shell command: ${commandAsked(d.tool, 'x')} . Then say done.`)
      await d.waitFor('an approval card', (e) => e.type === 'approval_request')
      d.session().interrupt()
      await d.waitFor('the stop', (e) => e.type === 'state_change' && e.state === 'waiting_input')
    },
  },
  {
    name: 'queued',
    tools: ANY_TOOL,
    async run(d) {
      const session = d.session()
      if (session.sendTracked) {
        await Promise.all([session.sendTracked('Write a two-sentence story about a lighthouse.'), session.sendTracked('What is 2+2? Answer in one word.')])
        return
      }
      // A tool that names no receipt takes the second line while the first turn runs: both turns end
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
    // A short conversation, closed, then its folder's past conversations and the conversation read back, each in a process of its
    // own (#2479). A turn the provider refused leaves the person's line alone, which is still a conversation to list and read
    name: 'history',
    // Antigravity's is recorded on a scratch data folder the person signed in to (`frames-record.mts --agy-data`, #2612)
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
    // Writes, then a delete: what a tool asks about each, and how it names the call it asks about (#1562)
    name: 'files',
    tools: ANY_TOOL,
    preset: 'auto',
    async run(d) {
      await turn(d, 'Using your file tools, not the shell: create a file named gone.txt containing x, then delete gone.txt. Then say done.')
    },
  },
  {
    name: 'compact',
    tools: ANY_TOOL,
    async run(d) {
      await turn(d, 'Reply with exactly: one')
      // As Centralu sends its own compact (`SessionEvents.sendCompact`)
      await turn(d, '/compact', { compact: true })
      await turn(d, 'What did I ask you to reply with first? One word.')
    },
  },
]

/** The scenarios recorded for `tool` */
export const scenariosFor = (tool: string): Scenario[] => SCENARIOS.filter((s) => (s.tools ?? ACP_TOOLS).includes(tool))

/**
 * Drives `adapter` through one scenario; `bound` is how long a step may wait for a real CLI (0: no bound, for replays).
 * `how.session`: what the run adds to every session it opens (a model, no settings files); `how.seed`: puts the
 * scenario's files in the real working folder of a recording run; `how.replay`: the run is a replay, which ends at its first
 * mismatch with the recording (`ReplayState.failed`) and says what it waits for when a step stalls
 */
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
  const opts = { sessionId, cwd, permissionPreset: scenario.preset ?? ('ask' as const), projectTrusted: true, ...scenario.session?.(), ...how.session, ...(scenario.model ? { model: scenario.model } : {}) }
  if (scenario.files) how.seed?.(scenario.files)
  if (scenario.signedOut) {
    // The refusal is the recording: no session opens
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
        // The bound only ends a run against a real CLI that stopped answering; a replay is ended by its test's timeout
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
    // A scenario that failed leaves no process behind
    await handle.dispose()
  }
  return events
}
