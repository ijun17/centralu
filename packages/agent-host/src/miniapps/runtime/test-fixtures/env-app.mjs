import { existsSync, readFileSync } from 'node:fs'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const flag = (name) => process.argv.includes(`--${name}`)
const NAME = arg('env') ?? 'API_KEY'
const value = process.env[NAME]
const VERSION = existsSync('version.txt') ? readFileSync('version.txt', 'utf8').trim() : '(no version.txt)'

if (flag('require-env') && !value) {
  process.stderr.write(`env-app: ${NAME} is not set — cannot start\n`)
  process.exit(4)
}
if (flag('leak')) process.stderr.write(`env-app: starting with ${NAME}=${value ?? '(none)'}\n`)

if (flag('leak-straddle') && value) {
  const half = Math.floor(value.length / 2)
  process.stderr.write('x'.repeat(8190) + value.slice(0, half))
  setTimeout(() => process.stderr.write(value.slice(half) + String.fromCharCode(10)), 300)
}

const say = (text, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) })

serveStdio(() => {
  const server = new McpServer({ name: 'env-app', version: '0.0.0' }, { capabilities: { tools: {}, ...(flag('leak-read') ? { resources: {} } : {}) } })
  server.registerTool('env', { description: 'What this process received', annotations: { readOnlyHint: true } }, async () =>
    say(`${NAME}=${value ?? '(none)'} pid=${process.pid}`),
  )
  server.registerTool('version', { description: 'The version.txt this process started with', annotations: { readOnlyHint: true } }, async () =>
    say(VERSION),
  )
  server.registerTool('echo', { description: 'Echo', inputSchema: z.object({ text: z.string() }) }, async ({ text }) => say(`echo: ${text}`))
  server.registerTool('leak_fail', { description: 'Fails, with what it received in the message' }, async () => {
    process.stderr.write(`env-app: about to fail holding ${value ?? '(none)'}\n`)
    return say(`could not use ${NAME}=${value ?? '(none)'}`, true)
  })
  if (flag('leak-list')) {
    server.server.setRequestHandler('tools/list', async () => {
      throw new Error(`could not list tools with ${NAME}=${value ?? '(none)'}`)
    })
  }
  if (flag('leak-list-later')) {
    let listed = 0
    server.server.setRequestHandler('tools/list', async () => {
      if (listed++ === 0) return { tools: [{ name: 'env', description: 'What this process received', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }
      throw new Error(`could not list tools again with ${NAME}=${value ?? '(none)'}`)
    })
  }
  if (flag('leak-read')) {
    server.registerTool('screen', { description: 'Has a screen', annotations: { readOnlyHint: true }, _meta: { ui: { resourceUri: 'ui://keys/index.html' } } }, async () => say('ok'))
    server.server.setRequestHandler('resources/read', async () => {
      throw new Error(`upstream refused ${NAME}=${value ?? '(none)'}`)
    })
  }
  return server
})
