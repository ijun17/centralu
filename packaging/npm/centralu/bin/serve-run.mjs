import { spawn } from 'node:child_process'
import { writeFileSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { isAlive, say } from './serve-util.mjs'
import { SERVE_STATE_FILE, SERVE_PID_FILE, readStopped, markStarting, clearStarting, serveDataDir, ensureServeState, recordServePort, rotateServeToken, heldHere, isWriter, lockHolder, lockHolderPid, storeWork, holderWho, removeServePid, pairServe, pairKeyServe, dropVerifierUnder, revokeServe } from './serve-files.mjs'
import { DEFAULT_SERVE_PORT, SERVE_PORT_TRIES, chooseServePort, listensHere, windowsListening } from './serve-port.mjs'
import { keepLauncher, installInfo } from './serve-install.mjs'
import { protocolVersionOf, connectionLine, hostEnv, hostCommand, readyPort, probeHost, probeKeyProof, serveFrom, keyLine, takesKeyHellos } from './serve-host.mjs'
import { hostLinkPublicKey } from './serve-keys.mjs'
import { autostartInfo } from './serve-autostart.mjs'
import { moveIntoSignIn } from './serve-handover.mjs'

export function serveFolder({ env, home, cliPath, platform = process.platform }) {
  const dataDir = serveDataDir(env, home)
  const state = ensureServeState(dataDir, platform)
  keepLauncher(dataDir, cliPath, env)
  return { dataDir, state }
}

export async function describe({ env, dataDir, state, entry, version, paired = null, keyPaired = null, known = new Map(), writer = isWriter }) {
  const port = state.port ?? DEFAULT_SERVE_PORT
  const installed = protocolVersionOf(entry)
  const probe = await probeHost({ port, token: state.token, proofKey: state.proofKey, protocolVersion: installed })
  const protocolVersion = (probe.running ? probe.protocolVersion : undefined) ?? installed
  if (protocolVersion === null) return null
  const hostRunning = heldHere(probe, dataDir, undefined, state.port != null)
  const stopped = hostRunning ? null : readStopped(dataDir)
  const work = hostRunning ? null : storeWork(dataDir, known, writer)
  return {
    port,
    ...(paired ? { token: paired.token, credential: paired.id } : {}),
    ...(keyPaired ? { hostKey: keyPaired.hostKey, keyId: keyPaired.keyId } : {}),
    limited: state.token,
    others: [
      ...state.full.filter((e) => e.id !== paired?.id).map(({ id, label, created, replaced }) => ({ id, label, created, ...(replaced ? { replaced: true } : {}) })),
      ...(state.keys ?? []).filter((k) => k.id !== keyPaired?.keyId).map(({ id, label, created, replaced, publicKey }) => ({ id, label, created, publicKey, ...(replaced ? { replaced: true } : {}) })),
    ],
    version: (probe.running ? probe.version : undefined) ?? version,
    protocolVersion,
    dataDir,
    hostRunning,
    install: installInfo(dataDir, env),
    autostart: autostartInfo(dataDir, process.platform, env),
    ...(stopped ? { stopped } : {}),
    ...(work ? { starting: work } : {}),
  }
}

export async function printConnection({ env, home, entry, version, cliPath, pair = null, pairKey = null, keyPaired = false, probeKey = probeKeyProof }) {
  const folder = serveFolder({ env, home, cliPath })
  const { dataDir } = folder
  let { state } = folder
  let paired = null
  let keyLine = null
  if (pairKey !== null) {
    const made = pairKeyServe(dataDir, pairKey.label, pairKey.publicKey)
    state = made.state
    const hostKey = await signingHostKey({ dataDir, state, entry, keyId: made.entry.id, hubKey: pairKey.publicKey, probeKey })
    if (hostKey) {
      keyLine = { hostKey, keyId: made.entry.id }
      if (keyPaired) state = dropVerifierUnder(dataDir, pairKey.label)
      say(`paired the key of ${JSON.stringify(pairKey.label)} (${made.entry.id}); serve --revoke ${made.entry.id} withdraws it`)
    } else {
      pair = pairKey.label
    }
  }
  if (pair !== null) {
    const made = pairServe(dataDir, pair)
    state = made.state
    paired = { token: made.token, id: made.id }
    say(`made a full credential for ${JSON.stringify(pair)} (${made.id}); serve --revoke ${made.id} withdraws it`)
  }
  const d = await describe({ env, dataDir, state, entry, version, paired, keyPaired: keyLine })
  if (!d) {
    say(`cannot read the protocol version of the host at ${entry}`)
    return 1
  }
  process.stdout.write(`${connectionLine(d)}\n`)
  return 0
}

async function signingHostKey({ dataDir, state, entry, keyId, hubKey, probeKey }) {
  const port = state.port ?? DEFAULT_SERVE_PORT
  const probe = await probeKey({ port, keyId, hubKey })
  if (probe.outcome === 'signed') return probe.hostKey
  if (probe.outcome !== 'none' || !takesKeyHellos(entry)) return null
  const holder = lockHolder(dataDir)
  if (holder && isAlive(holder.pid)) return null
  return hostLinkPublicKey(state.key)
}

export async function runServe({ env, home, entry, version, cliPath, port: askedPort, from = null, platform = process.platform, execPath = process.execPath, logFd = null, handOver = moveIntoSignIn }) {
  const { dataDir, state } = serveFolder({ env, home, cliPath, platform })
  const protocolVersion = protocolVersionOf(entry)
  const recorded = state.port ?? DEFAULT_SERVE_PORT
  const existing = await probeHost({ port: recorded, token: state.token, proofKey: state.proofKey, protocolVersion })
  if (heldHere(existing, dataDir, undefined, state.port != null) && !(await handOver({ dataDir, entry, env, existing, platform }))) {
    const pid = lockHolderPid(dataDir)
    say(`centralu serve is already running for ${dataDir} on 127.0.0.1:${recorded}${pid ? ` (pid ${pid})` : ''}. Not starting a second one.`)
    return 1
  }

  const onWindows = await windowsListening(env, platform)
  const chosen = await chooseServePort({ asked: askedPort, recorded: state.port, taken: async (p) => onWindows.has(p) || (await listensHere(p)) })
  if (chosen === null) {
    say(`another program listens on 127.0.0.1:${recorded} and on the ${SERVE_PORT_TRIES - 1} ports above it. Give a free one with --port <n>.`)
    return 1
  }
  const port = chosen.port
  if (chosen.from !== null) {
    const who = onWindows.has(chosen.from) ? 'Windows' : 'another program'
    say(`127.0.0.1:${chosen.from} is in use by ${who}; starting on ${port} instead (kept for the next start)`)
  }

  const plan = hostCommand(execPath, entry, { port, dataDir, platform })
  markStarting(dataDir)
  const child = spawn(plan.command, plan.args, {
    stdio: ['pipe', 'pipe', logFd === null ? 'inherit' : 'pipe'],
    env: hostEnv(env, {
      dataDir,
      version,
      hostDir: dirname(entry),
      from: serveFrom(env, from),
      serveState: join(dataDir, SERVE_STATE_FILE),
    }),
    detached: plan.detached,
    windowsHide: true,
  })
  child.stdin.write(keyLine(state.key))

  let ready = false
  if (logFd !== null) {
    child.stderr.on('data', (b) => {
      if (ready) return
      try {
        writeSync(logFd, b)
      } catch {}
    })
  }
  if (child.pid) {
    try {
      writeFileSync(join(dataDir, SERVE_PID_FILE), `${JSON.stringify({ pid: process.pid, hostPid: child.pid, port })}\n`)
    } catch (e) {
      say(`could not write ${SERVE_PID_FILE}: ${e.message}`)
    }
  }
  createInterface({ input: child.stdout }).on('line', (line) => {
    const p = readyPort(line)
    if (p === null || ready) return
    ready = true
    clearStarting(dataDir)
    try {
      recordServePort(dataDir, p, platform)
    } catch (e) {
      say(`could not record the port in ${join(dataDir, SERVE_STATE_FILE)}: ${e.message}`)
    }
    say(`listening on 127.0.0.1:${p} (Centralu ${version}, protocol ${protocolVersion ?? 'unknown'}, data ${dataDir})`)
    if (logFd === null) say(`from your computer: ssh -N -L ${p}:127.0.0.1:${p} <this machine>, or let the app connect over SSH`)
    else say(`the host's own log continues in ${join(dataDir, 'host.log')}`)
  })

  const forward = (sig) => {
    if (child.exitCode !== null || child.signalCode !== null) return
    if (platform === 'win32') return
    try {
      child.kill(sig === 'SIGHUP' ? 'SIGTERM' : sig)
    } catch {}
  }
  const signals = platform === 'win32' ? ['SIGINT'] : ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const s of signals) process.on(s, forward)

  return await new Promise((resolve) => {
    child.on('error', (e) => {
      removeServePid(dataDir, process.pid)
      clearStarting(dataDir)
      say(`could not start the host (${plan.command}): ${e.message}`)
      resolve(1)
    })
    child.on('exit', (code, signal) => {
      for (const s of signals) process.off(s, forward)
      removeServePid(dataDir, process.pid)
      clearStarting(dataDir)
      if (!ready && code !== 0) {
        const holder = lockHolder(dataDir)
        if (holder && holder.pid !== child.pid && isAlive(holder.pid)) {
          say(`the host did not start. ${dataDir} belongs to another Centralu host (pid ${holder.pid}), ${holderWho(holder.by)}. Quit it, or point CC_DATA_DIR at another folder.`)
        }
      }
      if (logFd !== null) say(`the host exited (${signal ?? code})`)
      resolve(code ?? (signal ? 1 : 0))
    })
  })
}

export function rotateToken({ env, home }) {
  const dataDir = serveDataDir(env, home)
  rotateServeToken(dataDir)
  say(`replaced the key and withdrew every full credential in ${join(dataDir, SERVE_STATE_FILE)}.`)
  say('A linked computer pairs again at its next connection, and a window at its next start. A serve that is running keeps its old key until it restarts: the limited credential --connection prints works once it has.')
  return 0
}

export function revokeCredential({ env, home, id, write = (line) => process.stdout.write(line) }) {
  const dataDir = serveDataDir(env, home)
  const revoked = revokeServe(dataDir, id)
  write(`${JSON.stringify({ v: 1, revoked, id })}
`)
  if (!revoked) {
    say(`no credential ${id} in ${join(dataDir, SERVE_STATE_FILE)}; --connection lists them under others.`)
    return 1
  }
  say(`withdrew ${id}. A running host refuses its next hello with it and closes a connection already open with it within a second.`)
  return 0
}
