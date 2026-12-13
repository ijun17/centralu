import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'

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


const RATE_LIMITED_PROVIDER = (url: string) => `model_provider = "recording"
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

export function temporaryClaudeConfig(parent: string): { finish(): void; mcpConfig(): string } {
  const real = join(process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude'), '.credentials.json')
  const home = join(parent, 'claude-config')
  mkdirSync(home, { recursive: true })
  const copy = join(home, '.credentials.json')
  if (!existsSync(real)) throw new Error('claude is not signed in through a credentials file: run `claude` and sign in first')
  copyFileSync(real, copy)
  const before = readFileSync(copy, 'utf8')
  process.env.CLAUDE_CONFIG_DIR = home
  process.env.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
  let done = false
  return {
    mcpConfig() {
      const server = join(home, 'probe-mcp.mjs')
      writeFileSync(server, PROBE_MCP)
      const file = join(home, 'probe-mcp.json')
      writeFileSync(file, JSON.stringify({ mcpServers: { probe: { command: 'node', args: [server] } } }))
      return file
    },
    finish() {
      if (done) return
      done = true
      try {
        const now = readFileSync(copy, 'utf8')
        if (now === before) return
        if (readFileSync(real, 'utf8') !== before) return console.error('[record] the sign-in was refreshed during the run, and the person\'s own file was too: left as it is')
        const next = `${real}.${process.pid}.tmp`
        writeFileSync(next, now, { mode: 0o600 })
        renameSync(next, real)
        console.log('[record] the sign-in was refreshed during the run: kept in the person\'s credentials file')
      } catch (e) {
        console.error(`[record] could not put the refreshed sign-in back into the person's credentials file: ${(e as Error).message}`)
      }
    },
  }
}

export function temporaryCodexHome(parent: string, signIn = true): { finish(): void; settings(which: 'mcp' | undefined, provider?: string): void } {
  const real = join(process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'), 'auth.json')
  const home = join(parent, 'codex-home')
  mkdirSync(home, { recursive: true })
  const copy = join(home, 'auth.json')
  if (signIn && !existsSync(real)) throw new Error('codex is not signed in: run `codex login` first')
  if (signIn) copyFileSync(real, copy)
  const before = signIn ? readFileSync(copy, 'utf8') : ''
  process.env.CODEX_HOME = home
  let done = !signIn
  return {
    settings(which, provider) {
      const config = join(home, 'config.toml')
      if (provider) {
        process.env.CC_RECORD_PROVIDER_KEY = 'not-a-key'
        return writeFileSync(config, RATE_LIMITED_PROVIDER(provider))
      }
      delete process.env.CC_RECORD_PROVIDER_KEY
      if (which !== 'mcp') return rmSync(config, { force: true })
      const server = join(home, 'probe-mcp.mjs')
      writeFileSync(server, PROBE_MCP)
      writeFileSync(config, `[mcp_servers.probe]\ncommand = "node"\nargs = [${JSON.stringify(server)}]\n`)
    },
    finish() {
      if (done) return
      done = true
      const now = readFileSync(copy, 'utf8')
      if (now === before) return
      if (readFileSync(real, 'utf8') !== before) return console.error('[record] the sign-in was refreshed during the run, and the person\'s own file was too: left as it is')
      const next = `${real}.${process.pid}.tmp`
      writeFileSync(next, now, { mode: 0o600 })
      renameSync(next, real)
      console.log('[record] the sign-in was refreshed during the run: kept in the person\'s auth file')
    },
  }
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

