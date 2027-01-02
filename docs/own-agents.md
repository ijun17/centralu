# Connect an agent of your own to Centralu

Centralu runs any agent that speaks the Agent Client Protocol (ACP, https://agentclientprotocol.com) on its standard input and output. The person adds it with a name and a command.

## 1. Look whether it speaks ACP already
Read its help and its documents for "acp" (`goose acp`, `qwen --acp`). If it does, there is nothing to write: go to 3.

## 2. If not, write an adapter
A small program, in any language, in a folder of its own in the person's home, such as `~/Centralu/agents/<name>/`: never in the project, a worktree or a temporary folder, which may be deleted. It starts the agent's own command and translates. One JSON object per line, on standard input and output; anything else it wants to say goes to standard error.

| It gets | It does |
|---|---|
| `initialize` | answers what it can do and its version |
| `session/new` `{ cwd }` | answers a new `sessionId` |
| `session/resume` `{ sessionId, cwd }` | goes on with that conversation in a new process, or answers an error when it is gone |
| `session/prompt` `{ sessionId, prompt }` | sends the answer as `session/update` while it comes, and answers `{ stopReason }` at the end. Centralu holds what the person writes meanwhile, so one prompt runs at a time |
| `session/cancel` `{ sessionId }`, without an id | stops the agent; the open prompt answers `cancelled` |

Any other request gets error -32601. This one runs as it is for an agent that takes a prompt as its last argument and keeps its conversation in the file it is given:

```js
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const [AGENT = 'pi', ...FIRST] = process.argv.slice(2)
const say = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const folders = new Map()
const running = new Map()

const opens = ({ sessionId = randomUUID(), cwd }) => {
  folders.set(sessionId, cwd)
  return { sessionId }
}

const asks = ({ sessionId, prompt }) =>
  new Promise((done, failed) => {
    const words = prompt.map((part) => part.text ?? part.uri ?? '').join('\n')
    const conversation = join(homedir(), '.my-agent', `${sessionId}.jsonl`)
    const agent = spawn(AGENT, [...FIRST, '--print', '--session', conversation, words], { cwd: folders.get(sessionId), stdio: ['ignore', 'pipe', 'inherit'] })
    running.set(sessionId, agent)
    agent.stdout.setEncoding('utf8').on('data', (text) =>
      say({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }),
    )
    agent.on('error', failed)
    agent.on('close', (code) => {
      if (agent.killed) done({ stopReason: 'cancelled' })
      else if (code) failed(new Error(`${AGENT} ended with ${code}`))
      else done({ stopReason: 'end_turn' })
    })
  })

const does = {
  initialize: () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, agentInfo: { name: 'my-agent', version: '1.0.0' } }),
  'session/new': opens,
  'session/resume': opens,
  'session/prompt': asks,
  'session/cancel': ({ sessionId }) => running.get(sessionId)?.kill(),
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params } = JSON.parse(line)
  const act = does[method]
  if (id === undefined) return act?.(params)
  if (!act) return say({ id, error: { code: -32601, message: `no ${method}` } })
  try {
    say({ id, result: await act(params) })
  } catch (e) {
    say({ id, error: { code: -32603, message: e.message } })
  }
})
```

Change the line that starts the agent to what its own help says. Mind these:
- A conversation has to go on after the process ended. An agent that makes its own ids: write down which one belongs to the `sessionId`, in a file beside the adapter.
- Stop the agent itself, not only the program in front of it. On Windows `kill()` ends one process only: `taskkill /PID <pid> /T /F` ends those below it too.
- On Windows `spawn` does not start the `.cmd` files npm installs: open the `.cmd`, and start the JavaScript file it names with `process.execPath`.
- No keys in the file or the command. The agent signs in with its own tool.

Commands the agent runs show as two updates: `{ sessionUpdate: 'tool_call', toolCallId, title: 'ls', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls' } }`, then `{ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: output } }] }`, or `failed`.

Worth adding once it runs, each by itself: questions (`elicitation/create`), models (`configOptions`), how full the conversation is (`usage_update`), past conversations (`session/list`, `session/load`). Leave out what the agent cannot do.

## 3. Check it
Tell the person first: the check has a few short turns with the agent, on the agent's own account.

    centralu check-agent <command>

In PowerShell, put `& ` in front of a line that starts with a quote.

It says in words what works. Fix what it says does not, and check again. A missing extra is no fault.

## 4. Hand it over
You cannot add it yourself: only the person can. Give them the name and the whole command, and say where: Settings → Agents → Your agents → Add.

The command is one line and has to work from any folder:
- Full paths, also for the program in front. Centralu looks a bare name up in the PATH of the person's login shell, and what stands there can change with a version manager. `node -p process.execPath` prints the path of `node`.
- Double quotes around a path with spaces. Backslashes are plain.
- On Windows the name of a program npm installed works as it is. Do not write a `.cmd` of your own: Centralu starts the file it names, without the arguments it adds.
- No shell: no `~`, `$HOME`, `&&` or `NAME=value` in front.
