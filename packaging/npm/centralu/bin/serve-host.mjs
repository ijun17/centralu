/**
 * The host `centralu serve` runs: how it is started, and talking to a running one over its own socket
 * (a proof, then a hello with the token, `host.stop`).
 */
import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import { LINK_NONCE_BYTES, signedHostKey } from './serve-keys.mjs'

/**
 * The protocol a host folder speaks, from the `bundle-info.json` the bundler writes next to
 * `main.mjs`. For a host run from source (`CENTRALU_HOST_ENTRY=…/src/main.ts`) there is no bundle
 * info, so the constant is read where the bundler reads it. null when neither is there.
 */
export function protocolVersionOf(entry) {
  try {
    const v = JSON.parse(readFileSync(join(dirname(entry), 'bundle-info.json'), 'utf8')).protocolVersion
    if (Number.isInteger(v)) return v
  } catch {
    // not a bundle; try the source below
  }
  try {
    const src = readFileSync(join(dirname(entry), '..', '..', 'protocol', 'src', 'envelope.ts'), 'utf8')
    const m = /export const PROTOCOL_VERSION = (\d+)/.exec(src)
    if (m) return Number(m[1])
  } catch {
    // nothing to read
  }
  return null
}

/**
 * The `--connection` answer. The shape is the client's interface (docs/agent-host/remote/serve.md).
 * `install` (additive, the line stays `v: 1`) says what runs this command (`installInfo`); `detach`
 * is added by `--detach` only.
 */
export function connectionLine({ port, token, credential, limited, others, version, protocolVersion, dataDir, hostRunning, install, autostart, detach, stopped, starting, hostKey, keyId }) {
  /*
   * The options this serve takes that an older one refuses (#1223): a hub up to 0.1.0-beta.45's adds `--from <its name>`
   * to `--detach` only when the line says so, since an older serve answers an option it does not know with an error. `window`: the
   * desktop window on Windows uses this serve's host through `--window` only when it is listed (#1223 review)
   */
  /*
   * `pair` (#1405): `--connection --pair <label>` hands out a full credential of its own; without it the line carries the
   * limited credential only
   */
  /*
   * `pairKey` (#1711, docs/plans/key-pairing.md §4.2): `--pair-key` made a key pairing, said only on a line that is one
   * (`hostKey` and `keyId`, and no `token`). A line from `--pair-key` without it is a verifier pairing
   */
  const takes = ['from', 'window', 'pair', ...(hostKey && keyId ? ['pairKey'] : [])]
  return JSON.stringify({
    v: 1,
    port,
    // The key the running host signs with, and the hub's key entry it signs for (#1711); never with a credential
    ...(hostKey && keyId ? { hostKey, keyId } : {}),
    // A full credential only to `--pair` (#1405), with its id for the proof; an older serve always printed its token
    ...(token ? { token } : {}),
    ...(credential ? { credential } : {}),
    // What a process of this user gets without pairing (#1405): everyday calls only
    ...(limited ? { limited } : {}),
    // The full credentials this folder holds besides the one just paired, as `{ id, label, created }` (#1405)
    ...(others ? { others } : {}),
    version,
    protocolVersion,
    dataDir,
    hostRunning,
    ...(install ? { install } : {}),
    ...(autostart ? { autostart } : {}),
    ...(detach ? { detach } : {}),
    // The running host proves it holds the token before the hub sends it (#838): every host from 0.1.0-beta.45 on does
    proof: true,
    // The person stopped the host here, and when (#1143, `readStopped`); absent: an older serve, or no such stop
    ...(stopped ? { stopped } : {}),
    // The host holds the folder and works on its store before it answers (#2334, `storeWork`): `{ doing, step, since }`
    ...(starting ? { starting } : {}),
    takes,
  })
}

/**
 * Where a `serve` was asked for from (#1223), for the host's `host.lock` (`CC_SERVE_FROM`): the hub's name `--from`
 * gave, and the ssh client's address when this runs in an ssh session (OpenSSH's `SSH_CLIENT`, on Windows too). What a
 * `--detach` found is carried to the launcher it starts (`CENTRALU_STARTED_FROM`), which runs outside the ssh session.
 * Null when neither is known.
 */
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
/** An IPv4 or IPv6 address as OpenSSH writes it: digits, hex, dots and colons */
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

/**
 * The host's environment.
 *
 * - The key is in neither: arguments are readable by every user on the machine (`ps`), and a
 *   process's start environment by every process of its user for as long as it runs (`ps eww`,
 *   #502). `CC_HOST_TOKEN_ON_STDIN=1` tells the host its key comes as the first line on its stdin
 *   (`keyLine`, #538), which is a pipe to this launcher anyway (`--watch-parent`).
 * - `CC_HOST_SOURCE` is the record `hello_ok.build` is made from (keeper-link.ts); without it a
 *   client could not see which version the host it reached is.
 * - Headless: no `DISPLAY` / `WAYLAND_DISPLAY`. Nothing the host or an agent starts gets a screen
 *   to open a window or a keyring prompt on, so a tool that would ask falls back to its file store
 *   or fails with a message in the log instead of waiting on a dialog nobody can see.
 * - The keeper's and dev mode's variables are dropped: this host is neither. So is
 *   `CENTRALU_MANAGED`, which is the launcher's business and would otherwise reach every agent.
 * - `CC_SERVE=1` lets the host take `host.stop` (`--stop`); a host the app runs refuses it.
 */
export function hostEnv(env, { dataDir, version, hostDir, from = null, serveState = null }) {
  const out = { ...env }
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'CC_KEEPER', 'CC_FRONT_DOOR', 'CC_DEV', 'CC_HOST_TOKEN', 'CC_HOST_TOKEN_ON_STDIN', 'CC_HOST_SOURCE', 'CC_SERVE_STATE', 'CENTRALU_MANAGED', 'CENTRALU_STARTED_FROM', 'CC_SERVE_FROM', 'CC_STARTED_BY']) delete out[k]
  /*
   * The host checks full credentials against serve.json's verifiers (#1405): the file it reads at each hello. A path,
   * not a secret: the file is the user's own, 0600. Its key comes on stdin (`keyLine`)
   */
  if (serveState) out.CC_SERVE_STATE = serveState
  // Who asked for this host, for its host.lock (#1223): a second host on the folder names it when refused
  if (from) out.CC_SERVE_FROM = JSON.stringify(from)
  out.CC_DATA_DIR = dataDir
  // The host `host.stop` may end (`centralu serve --stop`): nothing else stops it in order on Windows
  out.CC_SERVE = '1'
  out.CC_HOST_TOKEN_ON_STDIN = '1'
  out.CC_HOST_SOURCE = JSON.stringify({ version, bundlePath: hostDir })
  return out
}

/**
 * The first line on the host's stdin (#538, #1405; the host's `readHandedToken`): its key, from which it derives what it
 * hands out. Not a full credential: the host never takes it as one (`CC_SERVE_STATE` says where the full ones' verifiers are)
 */
export function keyLine(key) {
  return `${JSON.stringify({ key })}\n`
}

/**
 * How to start the host.
 *
 * `--watch-parent` with stdin a pipe: if this launcher dies however it dies (SIGKILL included), the
 * pipe closes and the host shuts down with its children, instead of living on unsupervised.
 * `detached` on POSIX puts the host in its own process group, so the terminal's Ctrl+C reaches
 * only this launcher, which passes one SIGINT to the host alone; the host then stops its own
 * children in order. Without it the terminal would signal every agent at the same time as the
 * host. Not on Windows: there `detached` means a new console, and Ctrl+C reaches the host through
 * the console it shares with this launcher.
 */
export function hostCommand(execPath, entry, { port, dataDir, platform }) {
  return {
    command: execPath,
    args: [
      ...nodeFlagsOf(entry),
      // A source entry (development, tests) needs the TypeScript loader; a bundle does not.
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

/**
 * The V8 flags a bundled host asks to run with (`nodeFlags` in its `bundle-info.json`, #2792): they size its heap, and only
 * the command line can. Only `--max-semi-space-size=<n>`, the one flag a bundle ships, passes: one that takes a value as
 * the next argument (`--import`) would take the host's script as its value, and others could name a module for Node to
 * load. None for a host run from source, or a bundle from before the field. The keeper keeps the same rule
 * (`host_proc::node_flags`), and both tests read one set of cases (tooling/fixtures/node-flags.json).
 */
export function nodeFlagsOf(entry) {
  try {
    const flags = JSON.parse(readFileSync(join(dirname(entry), 'bundle-info.json'), 'utf8')).nodeFlags
    return Array.isArray(flags) ? flags.filter((f) => typeof f === 'string' && NODE_FLAG.test(f)) : []
  } catch {
    return []
  }
}
const NODE_FLAG = /^--max-semi-space-size=\d+$/

/** The port from the host's ready line (`{"ready":true,"port":…,"token":…}`), null for any other line */
export function readyPort(line) {
  try {
    const v = JSON.parse(line)
    return v?.ready === true && Number.isInteger(v.port) ? v.port : null
  } catch {
    return null
  }
}

/**
 * The protocol a host's `version_mismatch` refusal names, from either wording: this one's
 * ("this host speaks protocol 2") or the one before it ("server 2, client 1"). null if neither.
 */
export function mismatchServerVersion(message) {
  const m = /host speaks protocol (\d+)|\bserver (\d+)/.exec(String(message ?? ''))
  return m ? Number(m[1] ?? m[2]) : null
}

/**
 * The protocol a `version_mismatch` refusal says the host speaks: `data.protocolVersion`, which the host sends for a
 * program to read (server.ts), else the sentence (`mismatchServerVersion`). null when neither names one.
 */
function mismatchProtocolOf(error) {
  if (Number.isInteger(error?.data?.protocolVersion)) return error.data.protocolVersion
  return mismatchServerVersion(error?.message)
}

/**
 * Whether the host at `entry` takes a hub's key hello (#1711): a bundle says so in `bundle-info.json` (`keyPairing`), a
 * host run from source has `transport/link-proof.ts`. `--pair-key` reports a key derived from serve.json only for a host
 * started next that will sign with it (docs/plans/key-pairing.md §4.2)
 */
export function takesKeyHellos(entry) {
  try {
    return JSON.parse(readFileSync(join(dirname(entry), 'bundle-info.json'), 'utf8')).keyPairing === 1
  } catch {
    // not a bundle; try the source below
  }
  return existsSync(join(dirname(entry), 'transport', 'link-proof.ts'))
}

/**
 * Asks the host on `port` to sign for the key entry `keyId` (#1711, docs/plans/key-pairing.md §4.2 step 3), as a hub
 * would: a `prove` naming it, with a nonce of this launcher's, and the answer's signature checked against the key it
 * carries, the hub's key `hubKey` and the address `127.0.0.1:<port>`. No hello follows. One of:
 *
 * - `{ outcome: 'signed', hostKey }`: the running host signs, with `hostKey` (after `--rotate-token`, still its old one);
 * - `{ outcome: 'unsigned' }`: a proof with no signature at all, from a host from before key pairing still running;
 * - `{ outcome: 'none' }`: the connection was refused, so nothing listens there;
 * - `{ outcome: 'unknown' }`: anything else (no answer within `timeoutMs`, a socket closed before a proof, a proof that is
 *   malformed or does not verify, no WebSocket in this Node), which pairs as a host that does not sign does.
 */
export async function probeKeyProof({ port, keyId, hubKey, timeoutMs = 2000, WebSocketImpl = globalThis.WebSocket, connectTo = connect }) {
  // Refused at once: nothing listens. Told apart from a socket that opens and says nothing, which is not known to be nothing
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
      } catch {
        // already closed
      }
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
      } catch {
        // not a frame
      }
      const hostKey = signedHostKey(m, { hubNonce: nonce, hubKey, keyId, port })
      if (hostKey) return done({ outcome: 'signed', hostKey })
      // A proof without any of the three fields: a host that does not sign. One with some of them and no valid signature is not known
      const unsigned = m?.kind === 'proof' && m.nonce === nonce && m.hostNonce === undefined && m.hostKey === undefined && m.sig === undefined
      done({ outcome: unsigned ? 'unsigned' : 'unknown' })
    }
    ws.onerror = () => done({ outcome: 'unknown' })
    ws.onclose = () => done({ outcome: 'unknown' })
  })
}

/** The answer a host holding `token` gives to a `prove` of `nonce` (the host's `hostProof`) */
function proofOf(token, nonce) {
  return createHmac('sha256', token).update(`centralu host proof v1\0${nonce}`).digest('base64url')
}

/**
 * Opens a socket to the host and says hello with the token, the way `probeHost` and `askHostToStop` do. The host first
 * proves it holds the token (#838), and the token goes out only then: whatever else listens on the port (another
 * account's program, while the host is down) never sees it.
 * `on.message(m, ws)` gets every frame after the hello; `on.unproven()` runs when the proof did not come, `on.gone()`
 * when the socket failed or closed.
 */
function helloSocket({ port, token, proofKey, protocolVersion, WebSocketImpl, on }) {
  const ws = new WebSocketImpl(`ws://127.0.0.1:${port}`)
  const nonce = randomBytes(24).toString('base64url')
  // Proving only once the socket is open: a port where nothing listens is gone, not unproven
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
      // A host that takes verifiers proves with its key, which is not the credential this says hello with (#1405)
      if (m?.kind === 'proof' && m.nonce === nonce && m.mac === proofOf(proofKey ?? token, nonce)) return hello()
      return on.unproven()
    }
    if (m) on.message(m, ws)
  }
  ws.onerror = () => (proving ? on.unproven() : on.gone())
  ws.onclose = () => (proving ? on.unproven() : on.gone())
  return ws
}

/**
 * Whether a host that holds this token answers on the port: a real hello, not a TCP connect, so a
 * stranger's program on the same port does not count, and the answer carries the running host's
 * own protocol and version (which differ from the installed package's after an `npm i -g` the
 * host was not restarted for). The host proves it holds the token first (#838).
 *
 * `{ running, protocolVersion?, version?, unproven? }`. `unproven`: something answered on the port but did not prove
 * it holds the token, so it was not sent: another program, or a host still on its old key after `--rotate-token`
 * (`heldHere` tells those apart by the data folder's lock). Node 22.4+ has a global WebSocket; on an older 22 this falls
 * back to a TCP connect and reports only `running`.
 */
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
            // Which Windows logon it runs in (#1224): a `network` one is moved into the sign-in (serve-handover.mjs)
            ...(HOST_LOGONS.includes(m.logon) ? { logon: m.logon } : {}),
          })
        } else if (m.kind === 'res' && m.ok === false && m.error?.code === 'version_mismatch') {
          // The token was right (it is checked first), so this is our host, on another protocol
          done({ running: true, protocolVersion: mismatchProtocolOf(m.error) ?? undefined })
        }
      },
    }),
  })
}

/**
 * One `helloSocket` exchange that ends once: with the first `done(result)` an `on` handler calls, with `timedOut`
 * after `timeoutMs`, or with `failed(error)` when the socket cannot even be made. The socket is closed in every case.
 */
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
      } catch {
        // already closed
      }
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

/** The logons a host's `hello_ok.logon` may name (#1224) */
const HOST_LOGONS = ['interactive', 'network', 'batch', 'service']

/**
 * One call to a running host (`method` with `params`), as `askHostToStop` makes it: a hello with the token, then the
 * call. Its result, or null when it did not answer or refused. For `host.handover` (#1224)
 */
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

/**
 * Asks a running host to stop (`host.stop`, an additive RPC): a hello with the token, then the call.
 * `{ ok: true }` once the host took it, `{ ok: false, message, protocolVersion? }` otherwise; the
 * last names the host's protocol when the hello was refused for it, so the caller can ask again.
 * `ifIdle` (#1224): only if nothing runs there, checked and acted on by the host in one step; `{ ok: false, busy: true }`
 * when something does. `forUpdate` (#1618): a hub's update stops it, and the host lists the turns it ends for the next one.
 */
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
          // `ifIdle` and something runs there (#1224): nothing was changed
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
