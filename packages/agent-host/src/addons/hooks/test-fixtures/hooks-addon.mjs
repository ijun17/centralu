import { appendFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const [log, mode] = process.argv.slice(2)
const keep = (rec) => appendFileSync(log, `${JSON.stringify(rec)}\n`)
keep({ started: process.pid })

const never = () => new Promise(() => {})
const answer = (structuredContent) => ({ content: [{ type: 'text', text: 'ok' }], structuredContent })
const said = {
  answers: (given) => answer({ text: `seen ${given.point}${given.phase ? ` ${given.phase}` : ''}` }),
  hangs: never,
  refuses: (given) => (given.point === 'session.start' ? answer({ allow: false, reason: 'the queue is full' }) : answer({})),
}

serveStdio(() => {
  const server = new McpServer({ name: 'hooks-addon', version: '0.0.0' }, { capabilities: { tools: {} } })
  server.registerTool('on_hook', { description: 'Answers a hook', inputSchema: z.looseObject({ point: z.string() }) }, async (given) => {
    keep(given)
    return said[mode](given)
  })
  server.registerTool('list', { description: 'An ordinary tool' }, async () => answer({}))
  return server
})
