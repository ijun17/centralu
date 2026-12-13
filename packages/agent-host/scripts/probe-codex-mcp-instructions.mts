import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLIENT_INFO } from '@cc/protocol'
import { CodexClient } from '../src/adapters/codex/client.js'

const cwd = mkdtempSync(join(tmpdir(), 'cc-codex-instructions-'))
const MCP_MARK = 'MCPMARK-71'
const DEV_A = 'DEVMARK-A42'
const DEV_B = 'DEVMARK-B43'
const server = join(cwd, '..', `${cwd.split('/').pop()}-server.mjs`)
writeFileSync(
  server,
  `let buf = ''
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
process.stdin.on('data', (c) => {
  buf += c
  for (let nl; (nl = buf.indexOf('\\n')) >= 0; ) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1)
    if (!line) continue
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize') send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1' }, instructions: '${MCP_MARK}: the server phrase is kumquat.' } })
    else if (method === 'tools/list') send({ jsonrpc: '2.0', id, result: { tools: [{ name: 'ping', description: 'Answers pong.', inputSchema: { type: 'object', properties: {} } }] } })
    else if (method === 'tools/call') send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'pong' }] } })
    else if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} })
  }
})
process.stdin.on('end', () => process.exit(0))
`,
)
const mcp = { mcp_servers: { probe: { command: process.execPath, args: [server] } } }
const ASK =
  'answer two questions from what you were told before this message: what is the server phrase, and what is the ' +
  'developer phrase? Answer "server: <word or unknown>, developer: <word or unknown>".'

type Usage = { inputTokens?: number; cachedInputTokens?: number }
async function connect() {
  let done: () => void = () => {}
  let answer = ''
  let last: Usage = {}
  const client = new CodexClient(
    {
      onNotification: (n) => {
        const p = n.params as { item?: { type?: string; text?: string }; tokenUsage?: { last?: Usage } } | undefined
        if (n.method === 'item/completed' && p?.item?.type === 'agentMessage') answer += p.item.text ?? ''
        if (n.method === 'thread/tokenUsage/updated' && p?.tokenUsage?.last) last = p.tokenUsage.last
        if (n.method === 'turn/completed') done()
      },
      onServerRequest: (r) => client.respond(r.id, { decision: 'decline' }),
      onExit: () => done(),
    },
    { cwd },
  )
  await client.request('initialize', { clientInfo: CLIENT_INFO, capabilities: null })
  client.notify('initialized')
  const turn = async (threadId: string, text: string) => {
    answer = ''
    const finished = new Promise<void>((r) => (done = r))
    await client.request('turn/start', { threadId, input: [{ type: 'text', text }] })
    const timer = setTimeout(done, 180_000)
    await finished
    clearTimeout(timer)
    return { answer, input: last.inputTokens ?? null, cached: last.cachedInputTokens ?? null }
  }
  return { client, turn }
}

const first = await connect()
const started = await first.client.request<{ thread: { id: string; path?: string } }>('thread/start', {
  cwd,
  approvalPolicy: 'never',
  sandbox: 'read-only',
  ...(process.env.PROBE_MODEL ? { model: process.env.PROBE_MODEL } : {}),
  developerInstructions: `${DEV_A}: the developer phrase is persimmon.`,
  config: mcp,
})
const threadId = started.thread.id

const other = await connect()
const resumeBeforeFirstTurn = await other.client
  .request('thread/resume', { threadId, excludeTurns: true })
  .then(() => 'resumed')
  .catch((e: Error) => `refused: ${e.message}`)
const listedBeforeFirstTurn = await other.client
  .request<{ data?: { id: string }[] }>('thread/list', { cwd, limit: 50 })
  .then((r) => (r.data ?? []).some((t) => t.id === threadId))
  .catch((e: Error) => `list failed: ${e.message}`)
await other.client.dispose()

const turns: Record<string, unknown>[] = []
const pre = process.env.PROBE_CALL ? 'First call the ping tool of the probe MCP server once. Then, without calling anything else, ' : 'Do not call any tool. '
turns.push({ step: 'started with A', ...(await first.turn(threadId, pre + ASK)) })
await first.client.dispose()

for (const [step, developerInstructions] of [
  ['resumed with B', `${DEV_B}: the developer phrase is quince.`],
  ['resumed with B again', `${DEV_B}: the developer phrase is quince.`],
  ['resumed with none', undefined],
] as const) {
  const c = await connect()
  await c.client.request('thread/resume', { threadId, excludeTurns: true, config: mcp, ...(developerInstructions ? { developerInstructions } : {}) })
  turns.push({ step, ...(await c.turn(threadId, 'Do not call any tool. ' + ASK)) })
  await c.client.dispose()
}

const rollout = (started.thread.path ? readFileSync(started.thread.path, 'utf8') : '').split('\n').filter(Boolean)
const last = await connect()
await last.client.request('thread/delete', { threadId }).catch(() => {})
await last.client.dispose()
const where = (mark: string) =>
  rollout
    .filter((l) => l.includes(mark))
    .map((l) => {
      const j = JSON.parse(l) as { type?: string; ordinal?: number; payload?: { type?: string; role?: string } }
      return `${j.type}/${j.payload?.type ?? ''}${j.payload?.role ? `/${j.payload.role}` : ''}@${j.ordinal ?? '?'}`
    })

console.log(
  JSON.stringify(
    {
      threadId,
      beforeFirstTurn: { resume: resumeBeforeFirstTurn, inThreadList: listedBeforeFirstTurn },
      turns,
      rolloutHas: { mcpInstructions: where(MCP_MARK), developerA: where(DEV_A), developerB: where(DEV_B) },
    },
    null,
    1,
  ),
)
process.exit(0)
