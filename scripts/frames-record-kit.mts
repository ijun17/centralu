import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { claudeKey } from '../packages/agent-host/src/adapters/claude/folder-records.js'
import { claudeConfigDir } from '../packages/agent-host/src/adapters/claude/lsp-plugins.js'

const PROBE_MCP = `let buf = ''
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
process.stdin.on('data', (c) => {
  buf += c
  for (let nl; (nl = buf.indexOf('\\n')) >= 0; ) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (!line) continue
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize') send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1' } } })
    else if (method === 'tools/list') send({ jsonrpc: '2.0', id, result: { tools: [{ name: 'ping', description: 'Answers pong.', inputSchema: { type: 'object', properties: { note: { type: 'string' } } } }] } })
    else if (method === 'tools/call') send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'pong' }] } })
    else if (id !== undefined) send({ jsonrpc: '2.0', id, result: {} })
  }
})
process.stdin.on('end', () => process.exit(0))
`


const LOCAL_PROVIDER = (url: string) => `model_provider = "recording"
[model_providers.recording]
name = "recording"
base_url = "${url}"
env_key = "CC_RECORD_PROVIDER_KEY"
wire_api = "responses"
request_max_retries = 2
stream_max_retries = 0
`

export async function rateLimitedApi(): Promise<{ url: string; requests(): number; close(): Promise<void> }> {
  let n = 0
  const server = createServer((req, res) => {
    n++
    req.resume()
    res.writeHead(429, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'Rate limit reached for requests. Please try again in 1s.', type: 'requests', code: 'rate_limit_exceeded' } }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}/v1`, requests: () => n, close: () => new Promise((resolve) => server.close(() => resolve())) }
}

export function claudeOnTheRealFolder(): void {
  process.env.DISABLE_AUTOUPDATER = '1'
  process.env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
}

export function removeClaudeConversations(cwd: string): void {
  rmSync(join(claudeConfigDir(), 'projects', claudeKey(cwd)), { recursive: true, force: true })
}

export function claudeMcpConfig(parent: string): string {
  const server = join(parent, 'probe-mcp.mjs')
  writeFileSync(server, PROBE_MCP)
  const file = join(parent, 'probe-mcp.json')
  writeFileSync(file, JSON.stringify({ mcpServers: { probe: { command: 'node', args: [server] } } }))
  return file
}

export function temporaryCodexHome(parent: string, provider: string): void {
  const home = join(parent, 'codex-home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'config.toml'), LOCAL_PROVIDER(provider))
  process.env.CODEX_HOME = home
  process.env.CC_RECORD_PROVIDER_KEY = 'not-a-key'
}

export async function removeDir(dir: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch (e) {
      if (tries >= 60) return console.error(`[record] could not remove ${dir}: ${(e as Error).message}`)
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}

