import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import { LINK_NONCE_BYTES, signedHostKey } from './serve-keys.mjs'

export function protocolVersionOf(entry) {
  try {
    const v = JSON.parse(readFileSync(join(dirname(entry), 'bundle-info.json'), 'utf8')).protocolVersion
    if (Number.isInteger(v)) return v
  } catch {}
  try {
    const src = readFileSync(join(dirname(entry), '..', '..', 'protocol', 'src', 'envelope.ts'), 'utf8')
    const m = /export const PROTOCOL_VERSION = (\d+)/.exec(src)
    if (m) return Number(m[1])
  } catch {}
  return null
}

export function connectionLine({ port, token, credential, limited, others, version, protocolVersion, dataDir, hostRunning, install, autostart, detach, stopped, starting, hostKey, keyId }) {
  const takes = ['from', 'window', 'pair', ...(hostKey && keyId ? ['pairKey'] : [])]
  return JSON.stringify({
    v: 1,
    port,
    ...(hostKey && keyId ? { hostKey, keyId } : {}),
    ...(token ? { token } : {}),
    ...(credential ? { credential } : {}),
    ...(limited ? { limited } : {}),
    ...(others ? { others } : {}),
    version,
    protocolVersion,
    dataDir,
    hostRunning,
    ...(install ? { install } : {}),
    ...(autostart ? { autostart } : {}),
    ...(detach ? { detach } : {}),
    proof: true,
    ...(stopped ? { stopped } : {}),
    ...(starting ? { starting } : {}),
    takes,
  })
}

export function serveFrom(env, hub = null) {
  const carried = parseStartedFrom(env.CENTRALU_STARTED_FROM)
  if (carried) return carried
  const ssh = String(env.SSH_CLIENT ?? env.SSH_CONNECTION ?? '').trim().split(/\s+/)[0] ?? ''
  const from = {
    ...(typeof hub === 'string' && FROM_NAME_RE.test(hub) ? { hub } : {}),
    ...(SSH_ADDRESS_RE.test(ssh) ? { ssh } : {}),
  }
  return from.hub || from.ssh ? from : null
}

const FROM_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/
const SSH_ADDRESS_RE = /^[0-9A-Fa-f.:]{2,64}$/

function parseStartedFrom(raw) {
  if (!raw) return null
  try {
    const v = JSON.parse(raw)
    const from = {
      ...(typeof v?.hub === 'string' && FROM_NAME_RE.test(v.hub) ? { hub: v.hub } : {}),
      ...(typeof v?.ssh === 'string' && SSH_ADDRESS_RE.test(v.ssh) ? { ssh: v.ssh } : {}),
    }
    return from.hub || from.ssh ? from : null
  } catch {
    return null
  }
}

export function hostEnv(env, { dataDir, version, hostDir, from = null, serveState = null, nextPort = false }) {
  const out = { ...env }
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'CC_KEEPER', 'CC_DEV', 'CC_HOST_TOKEN', 'CC_HOST_TOKEN_ON_STDIN', 'CC_HOST_SOURCE', 'CC_SERVE_STATE', 'CC_SERVE_NEXT_PORT', 'CENTRALU_MANAGED', 'CENTRALU_STARTED_FROM', 'CC_SERVE_FROM', 'CC_STARTED_BY', 'CC_SHELL_PATH']) delete out[k]
  if (serveState) out.CC_SERVE_STATE = serveState
  if (nextPort) out.CC_SERVE_NEXT_PORT = '1'
  if (from) out.CC_SERVE_FROM = JSON.stringify(from)
  out.CC_DATA_DIR = dataDir
  out.CC_SERVE = '1'
  out.CC_HOST_TOKEN_ON_STDIN = '1'
  out.CC_HOST_SOURCE = JSON.stringify({ version, bundlePath: hostDir })
  return out
}

export function keyLine(key) {
  return `${JSON.stringify({ key })}\n`
}

export function hostCommand(execPath, entry, { port, dataDir, platform }) {
  return {
    command: execPath,
    args: [
      ...nodeFlagsOf(entry),
      ...(entry.endsWith('.ts') ? ['--import', 'tsx'] : []),
      entry,
      '--port',
      String(port),
      '--db',
      join(dataDir, 'store.db'),
      '--watch-parent',
    ],
    detached: platform !== 'win32',
  }
}

export function nodeFlagsOf(entry) {
  try {
    const flags = JSON.parse(readFileSync(join(dirname(entry), 'bundle-info.json'), 'utf8')).nodeFlags
    return Array.isArray(flags) ? flags.filter((f) => typeof f === 'string' && NODE_FLAG.test(f)) : []
  } catch {
    return []
  }
}
const NODE_FLAG = /^--max-semi-space-size=\d+$/

export function readyPort(line) {
  try {
    const v = JSON.parse(line)
    return v?.ready === true && Number.isInteger(v.port) ? v.port : null
  } catch {
    return null
  }
}

export function mismatchServerVersion(message) {
  const m = /host speaks protocol (\d+)|\bserver (\d+)/.exec(String(message ?? ''))
  return m ? Number(m[1] ?? m[2]) : null
}

function mismatchProtocolOf(error) {
  if (Number.isInteger(error?.data?.protocolVersion)) return error.data.protocolVersion
  return mismatchServerVersion(error?.message)
}

export function takesKeyHellos(entry) {
  try {
    return JSON.parse(readFileSync(join(dirname(entry), 'bundle-info.json'), 'utf8')).keyPairing === 1
  } catch {}
  return existsSync(join(dirname(entry), 'transport', 'link-proof.ts'))
}

export async function probeKeyProof({ port, keyId, hubKey, timeoutMs = 2000, WebSocketImpl = globalThis.WebSocket, connectTo = connect }) {
  const reach = await new Promise((resolve) => {
    const s = connectTo({ host: '127.0.0.1', port })
    const done = (r) => {
      s.destroy()
      resolve(r)
    }
    s.setTimeout(timeoutMs, () => done('unknown'))
    s.once('connect', () => done('open'))
    s.once('error', (e) => done(e?.code === 'ECONNREFUSED' ? 'none' : 'unknown'))
  })
  if (reach !== 'open') return { outcome: reach }
  if (typeof WebSocketImpl !== 'function') return { outcome: 'unknown' }
  const nonce = randomBytes(LINK_NONCE_BYTES).toString('base64url')
  return new Promise((resolve) => {
    let ws = null
    let settled = false
    const done = (r) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws?.close()
      } catch {}
      resolve(r)
    }
    const timer = setTimeout(() => done({ outcome: 'unknown' }), timeoutMs)
    try {
      ws = new WebSocketImpl(`ws://127.0.0.1:${port}`)
    } catch {
      return done({ outcome: 'unknown' })
    }
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'prove', nonce, key: keyId }))
    ws.onmessage = (ev) => {
      let m = null
      try {
        m = JSON.parse(String(ev.data))
      } catch {}
      const hostKey = signedHostKey(m, { hubNonce: nonce, hubKey, keyId, port })
      if (hostKey) return done({ outcome: 'signed', hostKey })
      const unsigned = m?.kind === 'proof' && m.nonce === nonce && m.hostNonce === undefined && m.hostKey === undefined && m.sig === undefined
      done({ outcome: unsigned ? 'unsigned' : 'unknown' })
    }
    ws.onerror = () => done({ outcome: 'unknown' })
    ws.onclose = () => done({ outcome: 'unknown' })
  })
}

function proofOf(token, nonce) {
  return createHmac('sha256', token).update(`centralu host proof v1\0${nonce}`).digest('base64url')
}

function helloSocket({ port, token, proofKey, protocolVersion, WebSocketImpl, on }) {
  const ws = new WebSocketImpl(`ws://127.0.0.1:${port}`)
  const nonce = randomBytes(24).toString('base64url')
  let proving = false
  const hello = () => ws.send(JSON.stringify({ kind: 'hello', token, protocolVersion: protocolVersion ?? 0 }))
  ws.onopen = () => {
    proving = true
    ws.send(JSON.stringify({ kind: 'prove', nonce }))
  }
  ws.onmessage = (ev) => {
    let m
    try {
      m = JSON.parse(String(ev.data))
    } catch {
      m = null
    }
    if (proving) {
      proving = false
      if (m?.kind === 'proof' && m.nonce === nonce && m.mac === proofOf(proofKey ?? token, nonce)) return hello()
      return on.unproven()
    }
    if (m) on.message(m, ws)
  }
  ws.onerror = () => (proving ? on.unproven() : on.gone())
  ws.onclose = () => (proving ? on.unproven() : on.gone())
  return ws
}

export function probeHost({ port, token, proofKey, protocolVersion, timeoutMs = 2000, WebSocketImpl = globalThis.WebSocket }) {
  if (typeof WebSocketImpl !== 'function') return tcpProbe(port, timeoutMs)
  return helloExchange({
    port, token, proofKey, protocolVersion, WebSocketImpl, timeoutMs,
    timedOut: { running: false },
    failed: () => ({ running: false }),
    on: (done) => ({
      unproven: () => done({ running: false, unproven: true }),
      gone: () => done({ running: false }),
      message: (m) => {
        if (m.kind === 'hello_ok') {
          done({
            running: true,
            protocolVersion: Number.isInteger(m.protocolVersion) ? m.protocolVersion : undefined,
            version: typeof m.build?.version === 'string' ? m.build.version : undefined,
            ...(HOST_LOGONS.includes(m.logon) ? { logon: m.logon } : {}),
          })
        } else if (m.kind === 'res' && m.ok === false && m.error?.code === 'version_mismatch') {
          done({ running: true, protocolVersion: mismatchProtocolOf(m.error) ?? undefined })
        }
      },
    }),
  })
}

function helloExchange({ timeoutMs, timedOut, failed, on, ...hello }) {
  return new Promise((resolve) => {
    let ws = null
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws?.close()
      } catch {}
      resolve(result)
    }
    const timer = setTimeout(() => done(timedOut), timeoutMs)
    try {
      ws = helloSocket({ ...hello, on: on(done) })
    } catch (e) {
      done(failed(e))
    }
  })
}

function tcpProbe(port, timeoutMs) {
  return new Promise((resolve) => {
    const s = connect({ host: '127.0.0.1', port })
    const done = (running) => {
      s.destroy()
      resolve({ running })
    }
    s.setTimeout(timeoutMs, () => done(false))
    s.once('connect', () => done(true))
    s.once('error', () => done(false))
  })
}

const HOST_LOGONS = ['interactive', 'network', 'batch', 'service']

export function askHostRpc({ port, token, proofKey, protocolVersion, method, params = {}, timeoutMs = 5000, WebSocketImpl = globalThis.WebSocket }) {
  if (typeof WebSocketImpl !== 'function') return Promise.resolve(null)
  return helloExchange({
    port, token, proofKey, protocolVersion, WebSocketImpl, timeoutMs,
    timedOut: null,
    failed: () => null,
    on: (done) => ({
      unproven: () => done(null),
      gone: () => done(null),
      message: (m, ws) => {
        if (m.kind === 'hello_ok') ws.send(JSON.stringify({ kind: 'rpc', id: 'call', method, params }))
        else if (m.kind === 'res' && m.id === 'call') done(m.ok && m.result && typeof m.result === 'object' ? m.result : null)
        else if (m.kind === 'res' && m.ok === false) done(null)
      },
    }),
  })
}

export function askHostToStop({ port, token, proofKey, protocolVersion, ifIdle = false, forUpdate = false, timeoutMs = 5000, WebSocketImpl = globalThis.WebSocket }) {
  if (typeof WebSocketImpl !== 'function') return Promise.resolve({ ok: false, message: `Node ${process.version} has no WebSocket to ask with` })
  return helloExchange({
    port, token, proofKey, protocolVersion, WebSocketImpl, timeoutMs,
    timedOut: { ok: false, message: 'no answer in time' },
    failed: (e) => ({ ok: false, message: e.message }),
    on: (done) => ({
      unproven: () => done({ ok: false, message: 'what answers on the port did not prove it holds the token' }),
      gone: () => done({ ok: false, message: 'the connection closed' }),
      message: (m, ws) => {
        if (m.kind === 'hello_ok') ws.send(JSON.stringify({ kind: 'rpc', id: 'stop', method: 'host.stop', params: { ...(ifIdle ? { ifIdle: true } : {}), ...(forUpdate ? { forUpdate: true } : {}) } }))
        else if (m.kind === 'res' && m.id === 'stop' && m.ok && m.result?.ok === false) {
          done({ ok: false, busy: true, message: 'it has work running', activity: m.result.busy ?? null, calls: m.result.calls ?? 0 })
        } else if (m.kind === 'res' && m.id === 'stop') done(m.ok ? { ok: true } : { ok: false, message: m.error?.message ?? 'refused' })
        else if (m.kind === 'res' && m.ok === false) {
          const pv = m.error?.code === 'version_mismatch' ? mismatchProtocolOf(m.error) : null
          done({ ok: false, message: m.error?.message ?? 'refused', ...(pv !== null ? { protocolVersion: pv } : {}) })
        }
      },
    }),
  })
}
