import { readServeState, heldHere, startedByServe, foreignHolder, holderWho, lockHolder, lockHolderIsAlive, lockHolderPid, isLockWriter, isWriter, processCreatedAt, processStartTime, readServePid, storeWork, storeWorkText } from './serve-files.mjs'
import { DEFAULT_SERVE_PORT, listensHere } from './serve-port.mjs'
import { protocolVersionOf, probeHost, askHostToStop, askHostRpc } from './serve-host.mjs'
import { ownLogon } from './serve-windows.mjs'
import { isAlive, say, sleep, waitUntil } from './serve-util.mjs'

export async function stopServedHost({ dataDir, entry, platform = process.platform, ifIdle = false, forUpdate = false, waitOnWork = false, timeoutMs = 30_000, graceMs = 15_000, kill = (pid, sig) => process.kill(pid, sig), createdAt = processCreatedAt }) {
  const state = readServeState(dataDir)
  if (!state) return { ok: true, wasRunning: false, message: `no centralu serve has run for ${dataDir}` }
  const port = state.port ?? DEFAULT_SERVE_PORT
  const installed = protocolVersionOf(entry) ?? 0
  const own = { token: state.token, proofKey: state.proofKey }
  const probe = () => probeHost({ port, ...own, protocolVersion: installed })
  const known = new Map()
  const writer = (h) => isWriter(h, processStartTime, createdAt)
  const work = storeWork(dataDir, known, writer)
  if (work && waitOnWork && !(await probe()).running) {
    say(`the host is ${storeWorkText(work)}; waiting for it to finish before it is stopped`)
    while (storeWork(dataDir, known, writer) && !(await probe()).running) await sleep(500)
    await waitUntil(async () => (await probe()).running || !isLockWriter(lockHolder(dataDir), known, writer), WORK_TO_LISTEN_MS)
  }
  const first = await probe()
  const silent = !first.running && !first.unproven && (await heldSilently(dataDir, port, createdAt))
  if (!silent && !heldHere(first, dataDir, undefined, state.port != null)) {
    const other = foreignHolder(dataDir)
    const whose = other ? `. It belongs to another Centralu host (pid ${other.pid}), ${holderWho(other.by)}; not stopping it` : ''
    return { ok: true, wasRunning: false, ...(other ? { heldByOther: true } : {}), message: `centralu serve is not running for ${dataDir}${whose}` }
  }

  const hostPid = lockHolderPid(dataDir)
  const mayKill = startedByServe(dataDir)
  const launcher = readServePid(dataDir)
  const launcherPid = mayKill && launcher && hostPid && launcher.hostPid === hostPid ? launcher.pid : null
  const down = async () => !(await probe()).running && !(hostPid && isAlive(hostPid))

  let how = 'asked'
  let stopped = false
  let note = silent ? 'nothing listens on its port' : null
  if (silent && ifIdle) return { ok: false, wasRunning: true, message: `the host holds the folder but ${note}` }
  if (!silent) {
    let asked = await askHostToStop({ port, ...own, protocolVersion: first.protocolVersion ?? installed, ifIdle, forUpdate })
    if (!asked.ok && asked.protocolVersion !== undefined) asked = await askHostToStop({ port, ...own, protocolVersion: asked.protocolVersion, ifIdle, forUpdate })
    if (asked.busy) return { ok: false, wasRunning: true, busy: true, message: asked.message }
    stopped = asked.ok && (await waitUntil(down, timeoutMs))
    if (!asked.ok) note = `the host did not take the request to stop (${asked.message})`
  }
  if (!stopped) {
    const target = platform !== 'win32' && launcherPid ? launcherPid : mayKill ? hostPid : null
    if (hostPid && !mayKill) note = `${note ? `${note}; ` : ''}the lock names pid ${hostPid}, which centralu serve did not start, so it was not signalled`
    if (target) {
      how = platform === 'win32' ? 'ended' : 'signal'
      try {
        kill(target, 'SIGTERM')
      } catch {}
      stopped = await waitUntil(down, platform === 'win32' ? 5_000 : graceMs)
      if (!stopped && hostPid && isAlive(hostPid)) {
        how = 'ended'
        try {
          kill(hostPid, 'SIGKILL')
        } catch {}
        stopped = await waitUntil(down, 5_000)
      }
    }
    if (how === 'ended') note = `${note ? `${note}; ` : ''}ended the host without its shutdown`
    if (work && !waitOnWork && how !== 'asked') note = `${note ? `${note}; ` : ''}it was ${storeWorkText(work)}, which its next start does again`
  }
  if (launcherPid && launcherPid !== process.pid && !(await waitUntil(() => !isAlive(launcherPid), 5_000))) {
    try {
      kill(launcherPid, 'SIGKILL')
    } catch {}
  }
  if (!stopped) return { ok: false, wasRunning: true, how, message: `the host on 127.0.0.1:${port} is still running${note ? ` (${note})` : ''}` }
  return { ok: true, wasRunning: true, how, ...(note ? { message: note } : {}) }
}

async function heldSilently(dataDir, port, createdAt) {
  return startedByServe(dataDir) && lockHolderIsAlive(dataDir, processStartTime, createdAt) && !(await listensHere(port))
}

const WORK_TO_LISTEN_MS = 30_000

export const HANDOVER_WAIT_MS = 30 * 60_000

export async function moveIntoSignIn({
  dataDir,
  entry,
  env,
  existing,
  platform = process.platform,
  logonOf = () => ownLogon(env),
  stop = () => stopServedHost({ dataDir, entry, platform, ifIdle: true }),
  tell = null,
  pollMs = 30_000,
  maxWaitMs = HANDOVER_WAIT_MS,
  now = Date.now,
}) {
  if (platform !== 'win32' || existing?.logon !== 'network') return false
  if ((await logonOf()) !== 'interactive') return false
  const state = readServeState(dataDir)
  if (!state) return false
  const port = state.port ?? DEFAULT_SERVE_PORT
  const protocolVersion = existing.protocolVersion ?? protocolVersionOf(entry) ?? 0
  const own = { token: state.token, proofKey: state.proofKey }
  const sayHandover = (h) => askHostRpc({ port, ...own, protocolVersion, method: 'host.handover', params: { handover: h } })
  const report = (handover) => (tell ?? sayHandover)(handover)
  const pid = lockHolderPid(dataDir)
  say(`the host running for ${dataDir}${pid ? ` (pid ${pid})` : ''} runs in a network logon (started over ssh), where Git cannot use the credentials saved in Windows; moving it into this Windows sign-in once nothing runs there`)
  const t0 = now()
  let waiting = false
  for (;;) {
    if (!(await probeHost({ port, ...own, protocolVersion })).running) return true
    const r = await stop()
    if (r.ok) {
      say(`stopped it${r.how && r.how !== 'asked' ? ` (${r.how})` : ''}; starting the host in this sign-in`)
      return true
    }
    if (!r.busy) say(`could not stop it: ${r.message ?? 'no reason given'}; asking again later`)
    if (!waiting) {
      say('it has work running (a turn, an approval, a terminal or a command); waiting until it has none')
      await report({ state: 'waiting', since: t0 })
      waiting = true
    }
    if (now() - t0 >= maxWaitMs) {
      await report({ state: 'gave_up', since: now() })
      say(`gave up after ${Math.round(maxWaitMs / 60_000)} minutes: it still had work running. It moves into the sign-in at the next sign-in, or when a linked computer starts it again`)
      return false
    }
    await sleep(pollMs)
  }
}
