/**
 * `centralu serve --detach` and `--stop`: starting serve outside the ssh session that asked, and
 * stopping it in order (docs/plans/remote-hub.md §10.4).
 */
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

/**
 * What a detached launcher needs from the `--detach` that started it. A process created through WMI
 * does not inherit this environment: it gets the account's default one. Everything else it needs
 * (the token, the port) is in the data folder. Never a secret. `CC_UPDATES_OFFLINE`: a host a test started this way reaches
 * neither the registry nor npm (#2301). Not `CI`: what it decides in a host (installing by itself, following the hub) is
 * already off for this one, which neither the app nor the keeper started and which does not run from a hub's install.
 */
export const CARRIED_ENV = ['CC_DATA_DIR', 'CENTRALU_HOST_ENTRY', 'CENTRALU_MANAGED', 'CENTRALU_STARTED_FROM', 'CC_UPDATES_OFFLINE']

/**
 * `start` is how the launcher was started and why (`through WMI: <reason>`), which it writes into its first serve.log
 * line, so a host that ended up outside the Windows sign-in says why (#1223)
 */
export function encodeChildSpec({ env, log, start = null }) {
  const carried = {}
  for (const k of CARRIED_ENV) if (typeof env[k] === 'string' && env[k]) carried[k] = env[k]
  return Buffer.from(JSON.stringify({ log, env: carried, ...(start ? { start } : {}) }), 'utf8').toString('base64url')
}

/** `{ log, env, start? }` from `--detached-child=`, only the carried variables; null when it is not one */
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

/**
 * Starts the launcher outside this session (`detachHow`). `{ ok: true, pid, exited?, alive? }` once
 * something was created, `{ ok: false, blocked, message }` when nothing was: `blocked` is the WMI
 * refusal the hub falls back from.
 */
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
  // A Windows pid can be watched from Windows; from inside WSL it names nothing here
  /*
   * Measured on a Windows 11 laptop (2026-10-08): a `wsl.exe` that WMI creates can hang without
   * running anything in the distro (it starts a second wsl.exe and waits), while `wsl.exe --list`
   * from the same context answers. `--detach` reports that as a start that never ran, and ends what
   * it created rather than leave it waiting: this pid and its children, nothing else.
   */
  const taskkill = windowsTool(how, env, ['System32', 'taskkill.exe'])
  const stop = taskkill ? () => runCaptured(taskkill, ['/PID', String(answer.pid), '/T', '/F'], env) : null
  return { ok: true, pid: answer.pid, alive: how === 'wmi' ? () => isAlive(answer.pid) : null, stop }
}

/**
 * `centralu serve --detach` (docs/plans/remote-hub.md §10.4, S9): starts `serve` outside this
 * session (`detachHow`) and returns once its host answers a hello, so the caller, typically the
 * hub over ssh, can connect at once.
 *
 * stdout carries one JSON line, read by the hub (`links/tunnel.ts`): the connection line with
 * `hostRunning: true` and `detach: { ok: true, how, already }`, or `{ v: 1, detach: { ok: false,
 * how, reason, message } }`. `reason` is `wmi_blocked` when WMI created nothing or created something
 * that never ran, which the hub answers with a link-bound start; `exited` and `timeout` quote the
 * end of serve.log. Exit codes do not survive Windows' ssh (agent-host/remote/hub-links.md), so the line is
 * what counts; the exit code is 0 or 1 for a person at a prompt.
 *
 * A host that says it works on its store (`storeWork`, #2334) is not counted against the waits: each runs from when it
 * stops saying so. Past `workCapMs` from the start, with the work still said, the answer is `reason: 'starting'` with
 * the `work`: the host is fine and answers when its work is done, so the hub asks again later
 * rather than count a start that failed. The cap keeps the answer inside the hub's ssh deadline
 * (`SSH_DETACH_TIMEOUT_MS`, 120 s); the window's `--window` waits with none.
 *
 * `start` and the waits are parameters so tests can stand in for WMI, and `writer` for the identity of host.lock's writer.
 */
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
  // What the folder's host answers (a test's stand-in for the host coming up at a given moment)
  look = describe,
}) {
  // Created here, so the token exists before the launcher reads it and `answered` reads it again
  const { dataDir } = serveFolder({ env, home, cliPath, platform })
  const fail = (reason, message, extra = {}) => answerLine(write, 'detach', { ok: false, how, reason, message, ...extra })
  const began = Date.now()
  // What host.lock's writer was found to be, for every read of it during this start: a Windows lookup costs a PowerShell
  const known = new Map()
  let saidWork = null
  /**
   * The store work the folder's host says, said once on stderr for each kind; `{ over }` once it has run past the cap,
   * with the answer that says so
   */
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
  /**
   * Waits up to `ms` for the folder's host to answer, the time counted from the end of any work on its store it says. The
   * exit code once it answered, the cap on that work was reached, or `each` (once a round) ended the start with an answer
   * of its own; null when `ms` ran out
   */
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
  // A host that holds the folder and works on its store is this start already: waited for, never a second one beside it
  if (working()) {
    return (await waitForHost(true, how, timeoutMs)) ?? fail('timeout', `the host that holds ${dataDir} did not answer within ${Math.round(timeoutMs / 1000)} s of the end of its work on its data`)
  }
  /*
   * From here a start is in progress (#2150): a `--stop` meanwhile waits for it rather than find nothing running, write
   * the stopped mark and leave the host to come up after it. This process's record is removed on every way out; the
   * launcher it starts writes its own, which covers a launcher still starting when this gave up (`SERVE_STARTING_DIR`)
   */
  markStarting(dataDir)
  try {
    const log = join(dataDir, SERVE_LOG_FILE)
    /*
     * One start per log: the earlier ones are kept beside it, three of them (`rotateServeLog`, #1143), and its absence is
     * how a start that never ran shows. So a log that cannot be moved aside is removed rather than left to read as a start
     */
    const freshLog = () => rotateServeLog(log)

    /*
     * Windows: in the person's sign-in when someone is signed in (#1224), through the scheduled task, and through WMI only
     * when nobody is. WMI's process keeps this ssh session's network logon, where Git cannot use the credentials saved in
     * Windows. A task-started host that does not answer in time is left to the lock: the WMI start below then either
     * holds the folder or is refused by it, never a second host on it. Which way it went, and why, is one line of
     * serve.log (#1223): the task's serve writes no serve.log, so that line is written here; a WMI launcher writes its own
     */
    let notInSignIn = null
    if (how === 'wmi') {
      const s = await signIn({ dataDir, env, home, platform })
      if (s.started) {
        const line = `started centralu serve in the Windows sign-in (the scheduled task "${s.name}"); waiting for its host`
        say(line)
        freshLog()
        try {
          writeFileSync(log, `[centralu serve] ${line}\n`)
        } catch {
          // the line on stderr is all there is
        }
        const ended = await waitForHost(false, 'task', signInMs)
        if (ended !== null) return ended
        notInSignIn = `the host the sign-in task "${s.name}" started did not answer within ${Math.round(signInMs / 1000)} s`
        // The WMI launcher's first line says so; the task's line goes, so `serve.log.1` keeps the start before this one
        rmSync(log, { force: true, maxRetries: 5 })
      } else {
        notInSignIn = signInMissed(s)
      }
      say(`${notInSignIn}: starting the host through WMI${s.reason === 'nosession' ? ', outside any sign-in, where Git cannot use the credentials saved in Windows' : ''}`)
    }

    freshLog()
    // Where this was asked for from (#1223): the launcher runs outside this ssh session, so it is told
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
        // WMI said yes, and nothing ran: the process was stopped before Node started, or hangs (`startDetached`)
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

/**
 * How long `--detach` waits for a host that says it works on its store before it answers `starting` (`runDetach`): inside
 * the hub's ssh deadline for the whole command (`SSH_DETACH_TIMEOUT_MS`, 120 s), with room for ssh's connect and a cold start
 */
export const DETACH_WORK_CAP_MS = 90_000

/** Why the host was not started in the Windows sign-in, from `startInSignIn`'s answer, for serve.log and stderr */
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
  // It travels on the launcher's command line: bounded
  if (s.reason === 'error') return `the sign-in task failed: ${String(s.message).slice(0, 300)}`
  if (s.reason === 'off') return 'the sign-in task is turned off (CENTRALU_SIGNIN_TASK=off)'
  if (s.reason === 'no_launcher') return 'there is no launcher in the data folder for the sign-in task to run'
  return `the sign-in task was not used (${s.reason})`
}

/**
 * The launcher `--detach` started: `runServe` writing to serve.log. The carried variables are
 * already in `env` (centralu.mjs merges them before it looks for the host).
 */
export async function runDetachedChild({ spec, ...opts }) {
  let fd = null
  try {
    fd = openSync(spec.log, 'a')
    sayTo((text) => {
      try {
        writeSync(fd, text)
      } catch {
        // nowhere left to say it
      }
    })
  } catch {
    // no log: say() keeps stderr, which nobody reads; --detach then reports the start as never run
  }
  // One line saying how it was started and why (#1223), and what runs
  say(`started in the background${spec.start ? ` ${spec.start}` : ''} (pid ${process.pid}, Node ${process.version})`)
  try {
    return await runServe({ ...opts, logFd: fd })
  } catch (e) {
    say(e?.message ?? String(e))
    return 1
  }
}

/**
 * `centralu serve --stop` (docs/plans/remote-hub.md §10.4, S10): the running host stopped in order, over its own
 * socket, and waited for (`stopServedHost` in serve-handover.mjs, which the hand-over into the sign-in shares, #1224).
 *
 * stdout: one line, `{ v: 1, stop: { ok, wasRunning, how?, message? } }`.
 *
 * A stop that went through is remembered in the data folder (`markStopped`, #1143), so a linked hub does not start the
 * host again by itself; the next host that starts here removes the mark. Not for a hub's own stop, which starts the
 * host again itself (an update, a rollback): the hub runs it with `CENTRALU_STOP_BY=hub` (links/tunnel.ts `stopCommand`).
 * The window's "Quit completely" on this host runs it with `CENTRALU_STOP_BY=quit` (#1466), so the mark says the person quit
 * Centralu there, as the app's own host's does, not that they ran `serve --stop`.
 * With `CENTRALU_STOP_FOR=update` too (#1618), the host is asked to list the turns it ends, which the next host continues
 */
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
  /*
   * A start in progress (#2150, `SERVE_STARTING_DIR`): its host is not up yet, so the folder reads as not running, and
   * stopped here it would come up after the stop, under a stopped mark. Waited for while it has not taken the folder: a
   * host that has held host.lock for `LOCK_GRACE_MS` with its start still named is stopped as any running host is,
   * answering or not (one that hung before it listened, #1903, is ended by `stopServedHost`). The wait leaves the stop its share of the budget; when that is reached, a start
   * whose launcher is known (serve.pid) is ended, the launcher and the host it started, and any other is said to be
   * still starting, with nothing stopped. A hub's stop never ends a start whose host works on its store (`storeWork`,
   * #2334): it waits for it, as `stopServedHost` does with `waitOnWork`
   */
  const known = new Map()
  const automatic = env.CENTRALU_STOP_BY === 'hub'
  // What host.lock's writer was found to be, for every read of it during this stop
  const lockKnown = new Map()
  // Since when a live host holds host.lock while a start is still named: a host that is up ends its start within a moment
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
      } catch {
        // gone in the meantime
      }
    }
    const t1 = Date.now()
    while (ending.some((p) => isAlive(p)) && Date.now() - t1 < 5_000) await sleep(100)
    for (const pid of ending.filter((p) => isAlive(p))) {
      try {
        kill(pid, 'SIGKILL')
      } catch {
        // gone in the meantime
      }
    }
    const gone = !ending.some((p) => isAlive(p))
    if (gone) mark()
    return answerLine(write, 'stop', gone
      ? { ok: true, wasRunning: true, how: 'ended', message: `ended a start that was still in progress (pid ${ending.join(', ')})` }
      : { ok: false, wasRunning: true, starting: true, message: `centralu serve is still starting a host for ${dataDir}, and pid ${ending.join(', ')} did not end` })
  }
  /*
   * What is left of the budget: the host is waited for, after its request to stop, for all of it but the grace and the ends
   * that follow. A hub's stop has no budget (it waits on a host's work on its store): its host gets a whole shutdown
   */
  const left = deadline - Date.now()
  const timeoutMs = automatic ? 30_000 : Math.max(3_000, left - graceMs - 10_000)
  const stopped = await stopServedHost({ dataDir, entry, platform, forUpdate: env.CENTRALU_STOP_FOR === 'update', waitOnWork: automatic, timeoutMs, graceMs, kill })
  if (stopped.ok) mark()
  return answerLine(write, 'stop', stopped)
}

/**
 * The longest a whole `serve --stop` takes (#2150 review): the window's "Quit completely" gives it 60 s (keeper
 * `serve_window.rs` `STOP_TIMEOUT`), and so a start waited for and the stop after it fit in this together, with room.
 * Worst case: the wait up to `STOP_BUDGET_MS - STOP_RESERVE_MS`, then the host asked and waited for (at least 3 s), its
 * grace after a signal (10 s; Windows 5) and the ends that follow (5 s and 5 s)
 */
export const STOP_BUDGET_MS = 45_000
/**
 * How long a host may hold host.lock while its start is still named before `--stop` stops it rather than wait: a host that is
 * up ends its start at its ready line, and `--detach` answers within a look (250 ms) of that; one past this hung
 */
export const LOCK_GRACE_MS = 10_000
/** What the wait for a start leaves of the budget for the stop itself */
export const STOP_RESERVE_MS = 23_000
