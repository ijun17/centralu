import net from 'node:net'

export const RUN_META = 'centralu/runId'
const PROTOCOL_VERSION = '2025-11-25'

export const IDLE_MS = Number(process.env.CENTRALU_BROKER_IDLE_MS) || 60_000
export const MAX_TOTAL_MS = 60 * 60_000

export class BrokerError extends Error {
  constructor(message) {
    super(message)
    this.name = 'CentraluError'
  }
}

let conn = null

function open() {
  if (conn) return conn
  let sock
  try {
    sock = new net.Socket({ fd: 3, readable: true, writable: true })
  } catch (e) {
    throw new BrokerError(
      `Centralu's broker pipe (fd 3) is not open, so this mini app cannot ask Centralu for anything. ` +
        `This happens when server.mjs runs outside Centralu (for example by hand). (${e.message})`,
    )
  }
  sock.unref()
  const pending = new Map()
  const watchers = new Map()
  let nextId = 1
  let buf = ''
  let closedWith = null
  const failAll = (why) => {
    closedWith = why
    for (const p of pending.values()) p.fail(new BrokerError(why))
    pending.clear()
  }
  sock.setEncoding('utf8')
  sock.on('data', (chunk) => {
    buf += chunk
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (msg.method === 'notifications/progress') {
        pending.get(msg.params?.progressToken)?.progress(msg.params?.message)
        continue
      }
      if (msg.method === 'notifications/resources/updated') {
        for (const changed of watchers.get(msg.params?.uri) ?? []) changed()
        continue
      }
      if (msg.id === undefined || !pending.has(msg.id)) continue
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      p.settle()
      if (msg.error) p.reject(new BrokerError(`Centralu refused ${p.method}: ${msg.error.message ?? JSON.stringify(msg.error)}`))
      else p.resolve(msg.result)
    }
  })
  sock.on('error', (e) => failAll(`Centralu's broker pipe failed: ${e.message}`))
  sock.on('close', () => failAll("Centralu's broker pipe closed"))
  process.stdin.once('end', () => sock.destroy())

  const send = (msg) => sock.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
  const request = (method, params, { signal, onProgress } = {}) =>
    new Promise((resolve, reject) => {
      if (closedWith) return reject(new BrokerError(closedWith))
      const id = nextId++
      const started = Date.now()
      const what = method === 'tools/call' && typeof params?.name === 'string' ? params.name : method
      let idle = null
      let total = null
      const cleanup = () => {
        clearTimeout(idle)
        clearTimeout(total)
        signal?.removeEventListener('abort', onAbort)
        if (pending.size === 0) sock.unref()
      }
      const giveUp = (why) => {
        if (!pending.delete(id)) return
        cleanup()
        send({ method: 'notifications/cancelled', params: { requestId: id, reason: why } })
        reject(new BrokerError(why))
      }
      const armIdle = () => {
        clearTimeout(idle)
        idle = setTimeout(() => giveUp(`Centralu said nothing about ${what} for ${IDLE_MS / 1000}s`), IDLE_MS)
        idle.unref?.()
      }
      const onAbort = () => giveUp(`${what} was cancelled because the tool call that asked was cancelled`)
      sock.ref()
      pending.set(id, {
        method: what,
        resolve,
        reject,
        settle: cleanup,
        fail: (err) => {
          cleanup()
          reject(err)
        },
        progress: (message) => {
          armIdle()
          onProgress?.(message)
        },
      })
      armIdle()
      total = setTimeout(() => giveUp(`${what} ran past ${MAX_TOTAL_MS / 60_000} minutes (started ${new Date(started).toISOString()})`), MAX_TOTAL_MS)
      total.unref?.()
      const withToken = params && typeof params === 'object' ? { ...params, _meta: { ...params._meta, progressToken: id } } : params
      send({ id, method, params: withToken })
      if (signal) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })

  const ready = (async () => {
    await request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: process.env.CENTRALU_MINIAPP_ID ?? process.env.CENTRALU_APP_ID ?? 'centralu-miniapp', version: '1' },
    })
    send({ method: 'notifications/initialized' })
  })()
  conn = { request, ready, watchers }
  return conn
}

export async function callBroker(tool, args, runId, signal, onProgress) {
  const c = open()
  await c.ready
  return c.request('tools/call', { name: tool, arguments: args, _meta: { [RUN_META]: runId } }, { signal, onProgress })
}

async function ask(method, params) {
  const c = open()
  await c.ready
  return c.request(method, params)
}

export async function readResource(uri) {
  const { contents } = await ask('resources/read', { uri })
  return JSON.parse(contents[0].text)
}

export async function watchResource(uri, changed) {
  const { watchers } = open()
  const watching = watchers.get(uri) ?? new Set()
  watchers.set(uri, watching)
  watching.add(changed)
  const leave = () => watching.delete(changed) && watching.size === 0 && watchers.delete(uri)
  try {
    await ask('resources/subscribe', { uri })
  } catch (e) {
    leave()
    throw e
  }
  return async () => {
    if (leave()) await ask('resources/unsubscribe', { uri })
  }
}
