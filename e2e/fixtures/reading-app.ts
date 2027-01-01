import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const READING_APP = 'reading-list'

const runtime = fileURLToPath(new URL('../../packages/agent-host/app-template/runtime', import.meta.url))

export function plantReadingApp(project: string): void {
  const dir = join(project, '.centralu', 'apps', READING_APP)
  mkdirSync(dir, { recursive: true })
  cpSync(runtime, join(dir, 'runtime'), { recursive: true })
  const manifest = { manifestVersion: 1, id: READING_APP, name: 'Reading list', version: '0.1.0', description: 'What is left to read.', server: { command: 'node', args: ['server.mjs'] } }
  writeFileSync(join(dir, 'centralu.miniapp.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'server.mjs'), SERVER)
}

const SERVER = `import { McpServer, serveStdio, z, centralu } from './runtime/centralu-app-runtime.mjs'

const say = (text) => ({ content: [{ type: 'text', text }] })

serveStdio(() => {
  const server = new McpServer({ name: '${READING_APP}', version: '0.1.0' }, { capabilities: { tools: {} } })
  centralu.tool(server, 'sort_out', { title: 'Sort out what was read', description: 'Takes what was read off the list.', inputSchema: z.object({}) }, async () => say('3 taken off'))
  centralu.tool(server, 'fetch_new', { title: 'Fetch new articles', description: 'Reads the feeds.', inputSchema: z.object({}) }, async () => say('2 new'))
  centralu.tool(server, 'add', { title: 'Add an article', description: 'Adds one.', inputSchema: z.object({ url: z.string() }) }, async () => say('added'))
  return server
})
`
