#!/usr/bin/env node
import { spawn } from 'node:child_process'

const [model, command, ...args] = process.argv.slice(2)
const OWN_ID = 'recording-model'
const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'] })

process.stdin.pipe(child.stdin)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('exit', (code) => process.exit(code ?? 1))

let buffer = ''
child.stdout.on('data', (chunk) => {
  buffer += chunk
  for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
    const line = buffer.slice(0, end + 1)
    buffer = buffer.slice(end + 1)
    let frame = null
    try {
      frame = JSON.parse(line)
    } catch {}
    if (frame?.id === OWN_ID) continue
    process.stdout.write(line)
    const sessionId = frame?.result?.sessionId
    if (typeof sessionId === 'string' && frame.result.models) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: OWN_ID, method: 'session/set_model', params: { sessionId, modelId: model } })}\n`)
    }
  }
})
