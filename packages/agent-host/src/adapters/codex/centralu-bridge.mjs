#!/usr/bin/env node
import { WebSocket } from 'ws'

const URL_ = process.env.CC_HOST_URL
const TOKEN = process.env.CC_BRIDGE_TOKEN
const SESSION_ID = process.env.CC_SESSION_ID
const HOST_PROTOCOL = 2
const CALL_TIMEOUT_MS = 280_000

const log = (...a) => process.stderr.write(`[cc-bridge] ${a.join(' ')}\n`)

let ws = null
let nextId = 1
const pending = new Map()

function connect() {
  return new Promise((resolve, reject) => {
    const sock = new WebSocket(URL_)
    const fail = (e) => reject(e instanceof Error ? e : new Error(String(e)))
    sock.on('error', fail)
    sock.on('message', (raw) => {
      let f
      try {
        f = JSON.parse(String(raw))
      } catch {
        return
      }
      if (f.kind === 'res') {
        const p = pending.get(f.id)
        if (!p) return
        pending.delete(f.id)
        if (f.ok) p.resolve(f.result)
        else p.reject(new Error(f.error?.message ?? 'host error'))
      }
    })
    sock.on('close', (code) => {
      if (ws === sock) ws = null
      const why =
        code === 4001
          ? 'Centralu refused this bridge\'s credential; restart the session to get a new one'
          : 'the connection to Centralu closed before it answered; call the tool again'
      for (const [id, p] of pending) {
        pending.delete(id)
        p.reject(new Error(why))
      }
    })
    sock.on('open', () => {
      sock.send(JSON.stringify({ kind: 'hello', token: TOKEN, protocolVersion: HOST_PROTOCOL }))
      ws = sock
      resolve(sock)
    })
  })
}

async function rpc(method, params, timeoutMs = 60000) {
  if (!ws || ws.readyState !== 1) await connect()
  const id = String(nextId++)
  ws.send(JSON.stringify({ kind: 'rpc', id, method, params }))
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`${method} timed out`))
    }, timeoutMs)
  })
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const ok = (id, result) => send({ jsonrpc: '2.0', id, result })
const err = (id, message) => send({ jsonrpc: '2.0', id, error: { code: -32000, message } })

async function handle(msg) {
  const { id, method, params } = msg

  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'centralu', version: '1' },
      ...(process.env.CC_INSTRUCTIONS ? { instructions: process.env.CC_INSTRUCTIONS } : {}),
    })
  }
  if (method === 'notifications/initialized') return
  if (method === 'ping') return ok(id, {})

  if (method === 'tools/list') {
    try {
      const tools = await rpc('assistant.tools', { sessionId: SESSION_ID })
      return ok(id, { tools })
    } catch (e) {
      return err(id, `Could not get the tool list — ${e.message}`)
    }
  }

  if (method === 'tools/call') {
    try {
      const r = await rpc(
        'assistant.tool',
        { sessionId: SESSION_ID, name: params?.name, args: params?.arguments ?? {} },
        CALL_TIMEOUT_MS,
      )
      if (Array.isArray(r.content)) return ok(id, { content: r.content, isError: r.isError === true, ...(r.structuredContent ? { structuredContent: r.structuredContent } : {}) })
      return ok(id, { content: [{ type: 'text', text: r.text }], isError: r.isError === true })
    } catch (e) {
      const timedOut = /timed out/.test(e.message)
      const after = timedOut
        ? ' The host may have finished it anyway, so whether anything was created is not known here.' +
          (params?.name === 'sessions' && ['create_sub', 'create'].includes(params?.arguments?.action) ?' Call sessions(action="find") to see whether a new session exists before starting another.' : '') +
          ' Do not do the work with your own subagents instead: tell the person and let them decide.'
        : ''
      return ok(id, { content: [{ type: 'text', text: `Could not run the tool — ${e.message}.${after}` }], isError: true })
    }
  }

  if (id !== undefined) err(id, `Unsupported method: ${method}`)
}

if (!URL_ || !TOKEN || !SESSION_ID) {
  log('CC_HOST_URL, CC_BRIDGE_TOKEN, and CC_SESSION_ID are required')
  process.exit(1)
}

process.stdin.setEncoding('utf8')
let buf = ''
process.stdin.on('data', (chunk) => {
  buf += chunk
  for (;;) {
    const nl = buf.indexOf('\n')
    if (nl < 0) break
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    void handle(msg).catch((e) => log('Failed to process:', e.message))
  }
})
process.stdin.on('end', () => process.exit(0))
