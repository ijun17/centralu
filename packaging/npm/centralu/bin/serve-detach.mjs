import { spawn } from 'node:child_process'
import { existsSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { answerLine, isAlive, say, sayTo, runCaptured, tail, sleep } from './serve-util.mjs'
import { SERVE_LOG_FILE, serveDataDir, ensureServeState, markStopped, rotateServeLog, markStarting, clearStarting, liveStarts, lockHolder, isLockWriter, isWriter, readServePid, storeWork, storeWorkText } from './serve-files.mjs'
import { askPowershell, detachHow, windowsArg, wmiScript, parseWmiAnswer, wmiBlockedMessage, windowsPowershell, windowsTool, wslCommandLine } from './serve-windows.mjs'
import { CHILD_FLAG } from './serve-args.mjs'
import { startInSignIn } from './serve-autostart.mjs'
import { stopServedHost } from './serve-handover.mjs'
import { connectionLine, serveFrom } from './serve-host.mjs'
import { describe, runServe, serveFolder } from './serve-run.mjs'
import { clockOf } from './serve-switch.mjs'

export const CARRIED_ENV = ['CC_DATA_DIR', 'CENTRALU_HOST_ENTRY', 'CENTRALU_MANAGED', 'CENTRALU_STARTED_FROM', 'CC_UPDATES_OFFLINE']

export function encodeChildSpec({ env, log, start = null }) {
  const carried = {}
  for (const k of CARRIED_ENV) if (typeof env[k] === 'string' && env[k]) carried[k] = env[k]
  return Buffer.from(JSON.stringify({ log, env: carried, ...(start ? { start } : {}) }), 'utf8').toString('base64url')
}

export function decodeChildSpec(raw) {
  try {
    const v = JSON.parse(Buffer.from(String(raw), 'base64url').toString('utf8'))
    if (typeof v?.log !== 'string' || !v.log) return null
    const env = {}
    for (const k of CARRIED_ENV) if (typeof v.env?.[k] === 'string') env[k] = v.env[k]
    return { log: v.log, env, ...(typeof v.start === 'string' && v.start ? { start: v.start } : {}) }
  } catch {
    return null
  }
}

export async function startDetached({ how, execPath, args, env, cwd }) {
  if (how === 'setsid') {
    return await new Promise((resolve) => {
      let child
      try {
        child = spawn(execPath, args, { detached: true, stdio: 'ignore', cwd, env, windowsHide: true })
      } catch (e) {
        return resolve({ ok: false, blocked: false, message: `could not start ${execPath}: ${e.message}` })
      }
      child.once('error', (e) => resolve({ ok: false, blocked: false, message: `could not start ${execPath}: ${e.message}` }))
      child.once('spawn', () => {
        const exited = new Promise((r) => child.once('exit', (code, signal) => r(signal ?? code)))
        child.unref()
        resolve({ ok: true, pid: child.pid, exited })
      })
    })
  }
  const ps = windowsPowershell(how, env)
  if (!ps) return { ok: false, blocked: true, message: wmiBlockedMessage('Windows PowerShell is not reachable from this WSL distro') }
  let commandLine
  try {
    if (how === 'wmi') commandLine = [execPath, ...args].map(windowsArg).join(' ')
    else commandLine = wslCommandLine({ distro: env.WSL_DISTRO_NAME ?? '', user: userInfo().username, cwd, execPath, args })
  } catch (e) {
    return { ok: false, blocked: false, message: e.message }
  }
  const script = wmiScript({ commandLine, cwd: how === 'wmi' ? cwd : null })
  const answer = await askPowershell(ps, script, env, parseWmiAnswer)
  if (!answer.ok) return { ok: false, blocked: true, message: wmiBlockedMessage(answer.message) }
  const taskkill = windowsTool(how, env, ['System32', 'taskkill.exe'])
  const stop = taskkill ? () => runCaptured(taskkill, ['/PID', String(answer.pid), '/T', '/F'], env) : null
  return { ok: true, pid: answer.pid, alive: how === 'wmi' ? () => isAlive(answer.pid) : null, stop }
}

export async function runDetach({
  env,
  home,
  entry,
  version,
  cliPath,
  port = null,
  from = null,
  platform = process.platform,
  execPath = process.execPath,
  cwd = process.cwd(),
  start = startDetached,
  how = detachHow(platform, env),
  signIn = startInSignIn,
  signInMs = 20_000,
  timeoutMs = 30_000,
  noStartMs = 10_000,
  workCapMs = DETACH_WORK_CAP_MS,
  writer = isWriter,
  write = (line) => process.stdout.write(line),
  look = describe,
}) {
  const { dataDir } = serveFolder({ env, home, cliPath, platform })
  const fail = (reason, message, extra = {}) => answerLine(write, 'detach', { ok: false, how, reason, message, ...extra })
  const began = Date.now()
  const known = new Map()
  let saidWork = null
  const working = () => {
    const w = storeWork(dataDir, known, writer)
    if (!w) return null
    if (saidWork !== w.doing) say(`its host is ${storeWorkText(w)}; waiting for it`)
    saidWork = w.doing
    if (Date.now() - began < workCapMs) return { over: null }
    return { over: () => fail('starting', `the host is ${storeWorkText(w)}, since ${clockOf(w.since)}; it answers when that is done`, { work: w }) }
  }
  const answered = async (already, as = how) => {
    const d = await look({ env, dataDir, state: ensureServeState(dataDir, platform), entry, version, known, writer })
    if (!d?.hostRunning) return false
    write(`${connectionLine({ ...d, detach: { ok: true, how: as, already } })}\n`)
    return true
  }
  const waitForHost = async (already, as, ms, each = async () => null) => {
    let until = Date.now() + ms
    for (;;) {
      if (await answered(already, as)) return 0
      const w = working()
      if (w?.over) return w.over()
      if (w) until = Date.now() + ms
      else if (Date.now() >= until) return null
      const ended = await each()
      if (ended !== null) return ended
      await sleep(250)
    }
  }
  if (await answered(true)) return 0
  if (working()) {
    return (await waitForHost(true, how, timeoutMs)) ?? fail('timeout', `the host that holds ${dataDir} did not answer within ${Math.round(timeoutMs / 1000)} s of the end of its work on its data`)
  }
  markStarting(dataDir)
  try {
    const log = join(dataDir, SERVE_LOG_FILE)
    const freshLog = () => rotateServeLog(log)

    let notInSignIn = null
    if (how === 'wmi') {
      const s = await signIn({ dataDir, env, home, platform })
      if (s.started) {
        const line = `started centralu serve in the Windows sign-in (the scheduled task "${s.name}"); waiting for its host`
        say(line)
        freshLog()
        try {
          writeFileSync(log, `[centralu serve] ${line}\n`)
        } catch {}
        const ended = await waitForHost(false, 'task', signInMs)
        if (ended !== null) return ended
        notInSignIn = `the host the sign-in task "${s.name}" started did not answer within ${Math.round(signInMs / 1000)} s`
        rmSync(log, { force: true, maxRetries: 5 })
      } else {
        notInSignIn = signInMissed(s)
      }
      say(`${notInSignIn}: starting the host through WMI${s.reason === 'nosession' ? ', outside any sign-in, where Git cannot use the credentials saved in Windows' : ''}`)
    }

    freshLog()
    const asked = serveFrom(env, from)
    const childEnv = asked ? { ...env, CENTRALU_STARTED_FROM: JSON.stringify(asked) } : env
    const startedHow = `through ${how === 'wmi' ? 'WMI' : how === 'wsl' ? 'a WMI-created wsl.exe' : how}${notInSignIn ? `: ${notInSignIn}` : ''}`
    const args = [cliPath, 'serve', ...(port !== null ? ['--port', String(port)] : []), `${CHILD_FLAG}${encodeChildSpec({ env: childEnv, log, start: startedHow })}`]
    let started
    try {
      started = await start({ how, execPath, args, env, cwd })
    } catch (e) {
      return fail('failed', `could not start centralu serve in the background: ${e.message}`)
    }
    if (!started.ok) return fail(started.blocked ? 'wmi_blocked' : 'failed', started.message)
    say(`started centralu serve in the background (${how}, pid ${started.pid ?? 'unknown'}); waiting for its host`)

    let exited
    started.exited?.then((c) => (exited = c ?? 'unknown'))
    const t0 = Date.now()
    const ended = await waitForHost(false, how, timeoutMs, async () => {
      const why = tail(log)
      if (exited !== undefined) return fail('exited', `centralu serve exited (${exited}) before its host answered${why ? `:\n${why}` : ''}`)
      const gone = started.alive?.() === false
      if (how !== 'setsid' && !existsSync(log) && (gone || Date.now() - t0 > noStartMs)) {
        if (!gone) await started.stop?.()
        return fail('wmi_blocked', wmiBlockedMessage(gone ? `process ${started.pid} ended before it started` : `nothing started within ${Math.round(noStartMs / 1000)} s`))
      }
      if (gone) return fail('exited', `centralu serve exited before its host answered${why ? `:\n${why}` : ''}`)
      return null
    })
    if (ended !== null) return ended
    const why = tail(log)
    return fail('timeout', `the host did not answer within ${Math.round(timeoutMs / 1000)} s${why ? `:\n${why}` : ''}`)
  } finally {
    clearStarting(dataDir)
  }
}

export const DETACH_WORK_CAP_MS = 90_000

function signInMissed(s) {
  if (s.reason === 'nosession') {
    const n = s.desktops
    const unread = s.unreadable ? `, ${s.unreadable} of them with an owner WMI would not tell` : ''
    const seen =
      typeof n !== 'number'
        ? 'no Explorer of this account in a desktop session'
        : n === 0
          ? 'no Explorer in any desktop session'
          : `none of the ${n} Explorer${n === 1 ? '' : 's'} in desktop sessions is this account's${unread}`
    return `no Windows sign-in of this user was found (${seen})`
  }
  if (s.reason === 'error') return `the sign-in task failed: ${String(s.message).slice(0, 300)}`
  if (s.reason === 'off') return 'the sign-in task is turned off (CENTRALU_SIGNIN_TASK=off)'
  if (s.reason === 'no_launcher') return 'there is no launcher in the data folder for the sign-in task to run'
  return `the sign-in task was not used (${s.reason})`
}

export async function runDetachedChild({ spec, ...opts }) {
  let fd = null
  try {
    fd = openSync(spec.log, 'a')
    sayTo((text) => {
      try {
        writeSync(fd, text)
      } catch {}
    })
  } catch {}
  say(`started in the background${spec.start ? ` ${spec.start}` : ''} (pid ${process.pid}, Node ${process.version})`)
  try {
    return await runServe({ ...opts, logFd: fd })
  } catch (e) {
    say(e?.message ?? String(e))
    return 1
  }
}

export async function runStop({
  env,
  home,
  entry,
  platform = process.platform,
  budgetMs = STOP_BUDGET_MS,
  graceMs = 10_000,
  kill = (pid, sig) => process.kill(pid, sig),
  write = (line) => process.stdout.write(line),
  writer = isWriter,
}) {
  const dataDir = serveDataDir(env, home)
  const deadline = Date.now() + budgetMs
  const mark = () => {
    if (env.CENTRALU_STOP_BY !== 'hub') markStopped(dataDir, env.CENTRALU_STOP_BY === 'quit' ? 'quit' : 'stop')
  }
  const known = new Map()
  const automatic = env.CENTRALU_STOP_BY === 'hub'
  const lockKnown = new Map()
  let heldSince = null
  const tookTheFolder = () => {
    if (!isLockWriter(lockHolder(dataDir), lockKnown, writer)) return (heldSince = null), false
    heldSince ??= Date.now()
    return Date.now() - heldSince > LOCK_GRACE_MS
  }
  let waiting = false
  for (let starts = liveStarts(dataDir, known, { writer }); starts.length > 0 && !tookTheFolder(); starts = liveStarts(dataDir, known, { writer })) {
    if (!waiting) say(`centralu serve is starting a host for ${dataDir}; waiting for it, to stop it`)
    waiting = true
    if (Date.now() < deadline - STOP_RESERVE_MS || (automatic && storeWork(dataDir, lockKnown, writer))) {
      await sleep(100)
      continue
    }
    const launcher = readServePid(dataDir)
    const ending = launcher && starts.some((r) => r.pid === launcher.pid) ? [launcher.hostPid, launcher.pid].filter((p) => Number.isInteger(p) && isAlive(p)) : []
    if (ending.length === 0) {
      return answerLine(write, 'stop', { ok: false, wasRunning: true, starting: true, message: `centralu serve is still starting a host for ${dataDir}; nothing was stopped` })
    }
    for (const pid of ending) {
      try {
        kill(pid, platform === 'win32' ? 'SIGKILL' : 'SIGTERM')
      } catch {}
    }
    const t1 = Date.now()
    while (ending.some((p) => isAlive(p)) && Date.now() - t1 < 5_000) await sleep(100)
    for (const pid of ending.filter((p) => isAlive(p))) {
      try {
        kill(pid, 'SIGKILL')
      } catch {}
    }
    const gone = !ending.some((p) => isAlive(p))
    if (gone) mark()
    return answerLine(write, 'stop', gone
      ? { ok: true, wasRunning: true, how: 'ended', message: `ended a start that was still in progress (pid ${ending.join(', ')})` }
      : { ok: false, wasRunning: true, starting: true, message: `centralu serve is still starting a host for ${dataDir}, and pid ${ending.join(', ')} did not end` })
  }
  const left = deadline - Date.now()
  const timeoutMs = automatic ? 30_000 : Math.max(3_000, left - graceMs - 10_000)
  const stopped = await stopServedHost({ dataDir, entry, platform, forUpdate: env.CENTRALU_STOP_FOR === 'update', waitOnWork: automatic, timeoutMs, graceMs, kill })
  if (stopped.ok) mark()
  return answerLine(write, 'stop', stopped)
}

export const STOP_BUDGET_MS = 45_000
export const LOCK_GRACE_MS = 10_000
export const STOP_RESERVE_MS = 23_000
