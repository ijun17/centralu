import { takeLaunchEnv } from './lifecycle/launch-env.js'
import { readHandedToken } from './lifecycle/handed-token.js'
import { StartSequence, hostStdout, refuse } from './lifecycle/start.js'
import { parseArgs } from 'node:util'
import { randomBytes } from 'node:crypto'
import { homedir, hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { errorMessage, type NormalizedEvent } from '@cc/protocol'
import { chooseDataDir, dataRoot, keepDataFolderPrivate, migrateLegacyDataDir, privateDataFolderFor } from './data-dir.js'
import type { HostServer } from './transport/server.js'
import { deriveHttpSecret } from './transport/http.js'
import { assemble, link, type AssembleDeps } from './assembly.js'
import { PERSON } from './kernel/address.js'
import { Store, StoreTooNewError } from './dev-services/store.js'
import { createAdapters } from './adapters/registry.js'
import { wire as wireTerminal } from './terminal/index.js'
import { ensureToolPath } from './env-path.js'
import { copySwapMayPrompt } from './os.js'
import { acquireInstanceLock, lockConflictMessage } from './dev-services/instance-lock.js'
import { hostLogPath, startupBanner, teeStderrToFile } from './log-file.js'
import { createMemoryProbe } from './memory-probe.js'
import { hostDrain } from './drain.js'
import { realOs } from './os/real.js'
import { assistantFolderMove, moveAssistantFolders, stoppedNotice, withdrawFolderMoveNotices, type MoveOutcome } from './lifecycle/folder-move.js'
import { runGit, stopGitChildren } from './dev-services/git-exec.js'
import { stopsSettled, warmProcessTable } from './os/kill-tree.js'
import { Gate } from './lifecycle/gate.js'
import { Shutdown, stopPlan } from './lifecycle/shutdown.js'
import { crashRecorder, holdSignals, wireEndings } from './lifecycle/endings.js'
import { SystemEndNotice, askSystemStopping } from './lifecycle/system-end.js'
import { clearStoppedMark, markQuit, takeSystemEnd, updateResumeFolder, writeSystemEnd } from './lifecycle/stopped-mark.js'
import { ControlChannel } from './transport/keeper-control.js'
import { endHeld } from './lifecycle/keeper-held.js'
import { keeperHeldIo } from './keeper/children-client.js'
import { joinWorkJob, workJobLine, workJobWanted } from './lifecycle/work-job.js'
import { raceTimeout } from './timing.js'

/**
 * Agent Host entry point, and the host's start and stop order: the services are made by the assembly (assembly.ts).
 * dev: run directly with `pnpm host`. prod: started by the keeper or the window (docs/architecture.md §4)
 *
 * The start follows `START_ORDER` (lifecycle/start.ts), and each step below is marked with
 * `start.at(…)`: taking one out of turn throws. The shutdown is `stopPlan` (lifecycle/shutdown.ts),
 * run once by `Shutdown`; every way of ending is wired in `wireEndings` (lifecycle/endings.ts).
 */
const start = new StartSequence()

/*
 * What the launcher hands over (#280, keeper-link.ts), read once and taken out of the environment
 * before anything is spawned (lessons ST16): everything this host spawns (agents, terminals,
 * commands) inherits it otherwise, and none of them has any use for it.
 */
start.at('launch variables')
const launch = takeLaunchEnv()
/*
 * Windows (#1067): this host joins a job that ends what it starts when it ends. Terminals are the person's, not the
 * host's work: their broker is started first, so it is outside the job (terminal/broker-pty.ts). Asked now, so the
 * PowerShell it takes runs while the store opens; awaited at `work job`, before anything else is started.
 */
const terminalModule = wireTerminal()
if (workJobWanted()) terminalModule.startBroker((line) => console.error(`[agent-host] ${line}`))
const workJob = joinWorkJob()
/*
 * The token, when the launcher hands it over on stdin (#538) rather than in the environment. Read before the control
 * channel and the parent watch take stdin, which then see only what follows it. Without it no client could reach
 * this host, so a missing line ends the start (the supervisor's retry gets a fresh pipe).
 */
const handedToken = launch.tokenOnStdin
  ? await readHandedToken(process.stdin).catch((e: Error) => {
      console.error(`[agent-host] the launcher did not hand over the token: ${e.message}`)
      process.exit(1)
    })
  : launch.token

/**
 * The build identifier. The bundler swaps `__CC_BUILD__` for the actual commit
 * (running straight from source has no substitution, so it stays 'dev').
 */
declare const __CC_BUILD__: string | undefined
const BUILD = typeof __CC_BUILD__ === 'string' ? __CC_BUILD__ : 'dev'

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '5175' },
    token: { type: 'string' },
    db: { type: 'string' },
    /** Exits together if the parent dies (turned on by the supervisor) */
    'watch-parent': { type: 'boolean' },
    /** A script's host (measurements, smokes, #2583): Claude sessions leave the person's user settings out, so their hooks do not run */
    'without-user-settings': { type: 'boolean', default: false },
    memory: { type: 'boolean', default: false },
    /** Only a keeper of an earlier build passes it, to swap to this build; refused below (#1895) */
    standby: { type: 'boolean', default: false },
  },
})

// The person's own host (the app's, the keeper's, `serve`'s) always reads their settings: only a script starts a host without them
if (values['without-user-settings'] && launch.startedBy !== null) {
  console.error('[agent-host] --without-user-settings is for a host a script starts, not the app, the keeper or serve')
  process.exit(1)
}

/*
 * A host started to stand by for a swap (#280 step 3): only a keeper of an earlier build starts one, next to the host it
 * runs. This build swaps nothing (#1895): it goes before it touches the data folder or takes the lock, so that keeper's
 * swap fails and the host it runs keeps serving, untouched. A final refusal, so on stdout too: that keeper puts the last
 * plain lines its standby printed into the reason a failed start check gives, so the earlier window's bar says to quit.
 */
if (values.db === '') refuse('[agent-host] --db names no file: give the store a path, or start with --memory')
if (values.standby) refuse('[agent-host] not standing by: this build does not swap hosts; quit Centralu completely to run it')

/*
 * Control lines on stdin: the keeper's (#280 step 3) and the desktop window's, the host's parent, which stops it for an
 * update this way (#1895). From no one else: anyone else's stdin is not ours to read.
 */
const control = launch.underKeeper || launch.startedBy === 'app' ? new ControlChannel(process.stdin) : null

const token = values.token || handedToken || randomBytes(16).toString('hex')
/* The token is the keeper's only when the keeper started this host and handed it over (#280 step 4, below) */
const keeperToken = launch.underKeeper && !values.token && handedToken ? token : null
/*
 * The secret for the HTTP door (M4 P-2). A **different value** from the WebSocket token. Since
 * this value ends up as a path segment in an iframe's address and travels around in a URL, even if
 * it leaks the RPC door must stay closed. There is no way to set it from outside. The address is
 * built by the host as part of the RPC answer, so nobody needs to know this value in advance.
 *
 * Under the keeper it is derived one-way from the keeper's token instead of drawn at random, so
 * every host the keeper runs has the same one and a view's address survives the keeper restarting its host (#280 step 4;
 * why that keeps the two doors apart: `deriveHttpSecret`).
 */
const httpSecret = keeperToken ? deriveHttpSecret(keeperToken) : randomBytes(32).toString('base64url')

/**
 * The data folder.
 *
 * **dev and the packaged app use different folders.** If they shared one, running both at once
 * would leave two hosts holding the same store.db, each keeping a different session list.
 * Since starting dev with the packaged app still running is natural during development, they are
 * kept entirely separate.
 *
 * The move of a legacy folder happens here, but **announcing it is deferred** until the log is on:
 * said earlier, the line went to the parent's stderr instead of the file, and on the very first move
 * `host.log` had nothing in it, though this is the one line that explains why the folder disappeared.
 */
start.at('data folder')
let movedNote: string | null = null
function openDataDir(db: string | undefined): { dbPath: string; privateRoot: string } {
  const { dir, legacy, besideDb } = chooseDataDir(process.env, homedir(), db)
  // The folder #838 makes private: the default one stays the real data folder when a `--db` alone names a store in it
  const privateRoot = besideDb ? chooseDataDir(process.env, homedir()).dir : dir
  movedNote = legacy && migrateLegacyDataDir(legacy, dir) ? `[agent-host] data folder moved: ${legacy} -> ${dir}` : null
  mkdirSync(dir, { recursive: true })
  // Pins attachments, the Assistant home, and worktrees to all live under here (dev and prod diverge)
  process.env.CC_DATA_DIR = dir
  return { dbPath: db ?? join(dir, 'store.db'), privateRoot }
}
/** A store in memory and no `CC_DATA_DIR`: a data folder of its own, gone with the host, never the real one (#2734) */
function openMemoryDataDir(): void {
  if (process.env.CC_DATA_DIR) return
  const dir = mkdtempSync(join(tmpdir(), 'centralu-memory-'))
  process.env.CC_DATA_DIR = dir
  process.once('exit', () => {
    try {
      realOs().files.rmSync(dir, { recursive: true, force: true })
    } catch (e) {
      // A file Windows still holds: the folder stays, named, and the exit goes on
      console.error(`[agent-host] the in-memory data folder ${dir} was left: ${errorMessage(e)}`)
    }
  })
  console.error(`[agent-host] in memory, the data folder is ${dir} until the host exits`)
}
// SQLite reads `:memory:` as a store in memory, not a file, so `--db :memory:` is `--memory`
const inMemory = values.memory || values.db === ':memory:'
if (inMemory) openMemoryDataDir()
const opened = inMemory ? null : openDataDir(values.db)
const dbPath = opened?.dbPath ?? ':memory:'
// What this host starts carries its mark from here on, the one the leftover finder knows it by (#1898)
terminalModule.markOwnChildren(dbPath)
/*
 * The data folder is its owner's only (#838), before the store or the log opens a file in it. Only the data folder
 * itself: a `--db` elsewhere names a folder that is a test's or the person's (their home, say), left as it is; one alone
 * naming a store in the default folder still makes that folder private, however the path is written.
 */
const privateFolder = opened ? privateDataFolderFor(opened.dbPath, opened.privateRoot) : null
const madePrivate = privateFolder ? keepDataFolderPrivate(privateFolder) : []

/**
 * **Logging is turned on before anything else** (lessons HO3).
 *
 * Everything said below this line (PATH augmentation, instance-lock conflicts, codex's stderr,
 * unhandled rejections) ends up in the file. A Finder-launched app has stderr on /dev/null, so
 * turning it on late misses exactly the cases that go wrong at startup.
 */
start.at('log')
const stopLog = dbPath === ':memory:' ? () => {} : teeStderrToFile(hostLogPath(dirname(dbPath)))
if (dbPath !== ':memory:') console.error(startupBanner({ build: BUILD, db: dbPath, pid: process.pid }))
// Right after the banner: which start did the move has to be readable in the same spot
if (movedNote) console.error(movedNote)
if (madePrivate.length > 0) console.error(`[agent-host] data folder made private: ${madePrivate.join(', ')}`)

/*
 * A GUI app does not inherit the login shell's PATH: it is augmented first, to find the CLIs
 * (measured). It asks the person's own login shell, so nvm, mise and manual installs are caught too.
 */
start.at('path')
const pathResult = ensureToolPath()
if (pathResult.source !== 'unchanged') {
  console.error(`[agent-host] PATH augmented (${pathResult.source === 'shell' ? 'login shell' : 'default candidates'})`)
}

/**
 * Two hosts on the same data folder desync the session list and contend over SQLite (lessons LK2).
 * Failing to start with a stated reason is better than going quietly wrong.
 */
start.at('lock')
let lock: ReturnType<typeof acquireInstanceLock>
try {
  // Who started it, for the message a second host on this folder prints (#1223)
  lock = acquireInstanceLock(dbPath, undefined, {
    ...(launch.startedBy ? { by: launch.startedBy } : {}),
    ...(launch.serveFrom ? { from: launch.serveFrom } : {}),
  })
} catch (err) {
  // Ownership could not be checked at all (an unreadable ownership file): not starting is the safe answer (#82)
  refuse(`[agent-host] ${(err as Error).message}`)
  throw err
}
if (!lock.ok) {
  refuse(lockConflictMessage(lock.holder ?? lock.heldByPid, lock.lockPath, launch.refusedServe))
  process.exit(1)
}
/*
 * Under a keeper of beta.48 or older, what an earlier build's host gave it to hold, now that no host is up to take it
 * over: ended before the sessions are restored, so a turn it cut shows stopped and its Continue starts the only CLI
 * (`keeper-held.ts`).
 */
if (launch.underKeeper && dbPath !== ':memory:') {
  await endHeld(keeperHeldIo(dirname(dbPath)), (line) => console.error(line))
}
/*
 * The lock is released by one exit hook, which runs last whichever path led to the exit (HO5). A
 * signal handler that ends the process must never be attached here: handlers run in the order they
 * were added, and one that released the lock and exited first meant the real shutdown never ran.
 */
const ownership = lock
process.on('exit', ownership.release)
/*
 * Whether the last host was told the system was ending (lifecycle/system-end.ts, #1397), taken once this host holds the folder: a
 * notice found from now on is this host's own. Then the turns it cut were the system's
 */
const systemEnd = dbPath === ':memory:' ? null : takeSystemEnd(dirname(dbPath))
if (systemEnd) console.error(`[agent-host] the last host was told the system was ending, at ${new Date(systemEnd.at).toISOString()}`)
/** This host's notice that the system is ending, for the next start. A host in memory has no folder to write it in */
const systemEnding = new SystemEndNotice({
  write: dbPath === ':memory:' ? () => {} : writeSystemEnd(dirname(dbPath)),
  outlived: () => console.error('[agent-host] still running well after the system said it was ending: it did not end'),
})
/**
 * Asks the system whether it is ending (Linux: systemd, `askSystemStopping`), once, as this host begins to leave: whichever way
 * the leave began, `Shutdown` waits for the answer (at most a second), so it is written before the agents go. The time is the
 * leave's: the agents got the system's end with it. Its queries end with it, or with the host however it exits
 */
let systemQuestion: Promise<void> | null = null
let endSystemQuestion = () => {}
process.on('exit', () => endSystemQuestion())
const askSystem = (): Promise<void> | undefined => {
  if (systemQuestion) return systemQuestion
  const at = Date.now()
  const q = askSystemStopping()
  if (!q.stopping) return undefined
  endSystemQuestion = q.end
  systemQuestion = q.stopping.then((stopping) => {
    if (!stopping) return
    console.error('[agent-host] leaving as the system is stopping')
    systemEnding.notice(at)
  })
  return systemQuestion
}
// A host starting here is the person's start again: a linked hub may start one by itself once this one is gone (#1143).
// A host in memory has no data folder to say it in
if (dbPath !== ':memory:') clearStoppedMark(dirname(dbPath))
// The turns an update cut when it stopped the host before this one, and where this one lists those its own update stop ends (#1618)
const updateResume = dbPath === ':memory:' ? undefined : updateResumeFolder(dirname(dbPath))

start.at('hold signals')
const signals = holdSignals(process, (line) => console.error(line))

/*
 * A store a newer Centralu wrote, past what this host can read (#292), is refused like a lock
 * conflict (HO2). Any other failure to open still throws.
 */
start.at('store')
let store: Store
try {
  // What the store's opening does is said in host.lock, for whoever waits on this start (store/store-work.ts)
  store = new Store(dbPath, undefined, ownership.sayWork)
} catch (err) {
  if (!(err instanceof StoreTooNewError)) throw err
  refuse(err.message)
  process.exit(1)
}
start.at('adapters')
/*
 * What the host opens for the person stays outside its work job (lifecycle/work-job.ts): on Windows the terminal broker,
 * which is outside the job, starts it (Antigravity's sign-in page, review of #1685). Without a broker there is no job of
 * the host's either (or terminals start in the host too, and so does this)
 */
const adapters = createAdapters({ ...terminalModule.personOpener(), claudeUserSettings: !values['without-user-settings'], git: runGit })

/*
 * The Assistant's folders take their new names, with each tool's records of them, before any session is restored (#2532,
 * lifecycle/folder-move.ts). `CC_FOLDER_MOVE=dry-run` logs the plan and changes nothing
 */
const folderMove = await moveAssistantFolders(assistantFolderMove(store, adapters.values()), { dryRun: realOs().env.get('CC_FOLDER_MOVE') === 'dry-run' }).catch(
  // A failure the move did not foresee must not keep the host from starting: its journal stays, and the next start goes on with it
  (e: unknown): MoveOutcome => {
    console.error(`[folder-move] stopped: ${errorMessage(e)}`)
    return { kind: 'blocked', reasons: [errorMessage(e)], notices: [stoppedNotice(errorMessage(e))] }
  },
)
if (folderMove.kind === 'planned') {
  for (const line of [...folderMove.lines, ...folderMove.blocked.map((b) => `blocked: ${b}`)]) console.error(`[folder-move] dry run: ${line}`)
}

/*
 * Agents, terminals and project commands are spawned by this host and end with it, under a keeper too: no host uses
 * the keeper's children service any more (#1895 step 4)
 */
start.at('work job')
const workJobSaid = workJobLine(await workJob)
if (workJobSaid) console.error(workJobSaid)

start.at('services')
/*
 * What services send to screens goes through these until the server exists (HO11, lifecycle/gate.ts):
 * before then nobody is connected, and a frame or an event is not sent.
 */
const screens = new Gate<Parameters<HostServer['pushTerminal']>[0]>()
const events = new Gate<NormalizedEvent>()
/** The port listen takes: the bridge of an adapter that cannot attach a tool in-process connects back through it */
let port: number | undefined
// The services, made by the assembly (assembly.ts) over what the steps above hold
const assembleDeps: AssembleDeps = {
  store,
  adapters,
  launch,
  build: BUILD,
  token,
  httpSecret,
  port: Number(values.port),
  listening: () => port,
  events: events.push,
  screens: screens.push,
  terminal: terminalModule,
  keeperOpts: {
    ...(updateResume ? { updateResume } : {}),
    // The last host recorded that the system was ending (#1397)
    ...(systemEnd ? { systemEnd } : {}),
  },
  env: process.env,
  dataRoot: dataRoot(),
  themesFolder: join(dataRoot(), 'themes'),
  drain: hostDrain,
}
const host = assemble(assembleDeps)
const { mgr, apps, hostMailbox, terminals, commandRuns, hostUpdates, themes, activity } = host
const { updates, agentVersions } = hostUpdates
const { sleeper } = mgr
// The terminals and Run commands a linked hub's update ended come back (#1902), before any screen asks for them
hostUpdates.restartEnded(mgr.tenure.takeUpdateEnded(), {
  projectFolders: new Set(store.projects.listProjects().map((p) => mgr.projects.registry.cwdOf(p.id))),
  terminals,
  runs: commandRuns,
  log: (line) => console.error(line),
}, realOs())
await themes.start().catch((e: Error) => console.error(`[themes] the themes folder is unavailable: ${e.message}`))
// `CC_SLEEP_AFTER_MS` sets a shorter quiet period over the setting, for probes and tests (#568, sessions/sleep.ts)
if (process.env.CC_SLEEP_AFTER_MS) console.error(`[agent-host] idle sessions sleep after ${sleeper.afterMs() ?? 'never'} ms (CC_SLEEP_AFTER_MS)`)
/*
 * `host.stop` (`centralu serve --stop`). The server listens before the endings are wired below, so
 * a request in between is held and acted on once they are, like a signal during startup.
 */
let stopNow: (() => void) | null = null
let stopAsked = false
/** The stop is an update's (a linked hub's `host.stop { forUpdate }`, the window's or the keeper's stop line): what it ends, and the open app views, are written down for the next host */
let stoppingForUpdate = false
/** The one start of a stop for an update: the turns it ends are listed for the host that starts next (#1618) */
const beginStopForUpdate = () => {
  mgr.tenure.stopForUpdate()
  stoppingForUpdate = true
}
const stopFromRequest = (o: { forUpdate: boolean }, by = 'centralu serve --stop') => {
  console.error(`[agent-host] asked to stop (${by}${o.forUpdate ? ', for an update' : ''})`)
  if (o.forUpdate) beginStopForUpdate()
  if (stopNow) stopNow()
  else stopAsked = true
}
/*
 * The window stops the host it started for an update by a line on its stdin: it speaks no WebSocket, and `host.stop` is refused to a
 * host the app runs (#1895). The keeper does the same for "Apply now" since it holds no children (#1895 step 3), and stops a host for
 * good by a plain line, having no child service to say it on: the person quit Centralu here, which a linked hub must respect (#1143)
 */
if (control && (launch.startedBy === 'app' || launch.underKeeper)) {
  control.on('stop', (m) => {
    const forUpdate = m.forUpdate === true
    if (launch.underKeeper && !forUpdate && dbPath !== ':memory:') markQuit(dirname(dbPath))
    stopFromRequest({ forUpdate }, launch.underKeeper ? 'the keeper' : 'the window')
  })
}
/*
 * The system is ending (a shutdown, restart or sign-out), told by the parent that hears it: the window's Windows end-session
 * question, or the keeper (#1397). Said before the parent goes, so the cut turns this host's leave leaves are the system's. A serve
 * host has no such parent: the window tells it by `host.systemEnding` (#1970).
 * `cancelled`: the end was called off
 */
const systemEndingTold = (cancelled: boolean): void => {
  if (cancelled) {
    console.error('[agent-host] the system is no longer ending')
    systemEnding.cancel()
  } else {
    console.error('[agent-host] the system is ending')
    systemEnding.notice()
  }
}
control?.on('system-ending', (m) => systemEndingTold(m.cancelled === true))

/*
 * Linked machines (#82, docs/plans/remote-hub.md): this host is the hub for its own UI, and reaches the hosts of other machines the
 * person linked, each over the person's own ssh. Made here with the window's door over them; they start after listen (below), so a
 * slow ssh never holds up the window
 */
start.at('links')
/** What this host and its windows hold, a line a minute while switched on (#2792, memory-probe.ts); started once ready */
const memoryProbe = createMemoryProbe()
const { links, server, elevation } = link(host, assembleDeps, {
  // `MacBook-Pro`, not `.local`
  selfName: () => hostname().replace(/\.local$/i, '') || 'a linked computer',
  stopHost: launch.startedByServe && !launch.underKeeper ? (o) => stopFromRequest(o) : undefined,
  systemEnding: systemEndingTold,
  memoryProbe,
})
// From here on what services send reaches the server: its replay buffer, then whoever connects
screens.open((f) => server.pushTerminal(f))
events.open((e) => server.broadcast(e))

/*
 * The shutdown, as data (lifecycle/shutdown.ts): run at most once, whatever asks first; every step
 * runs even after one fails. Its steps refer to the services above, so it exists before listen and
 * any ending wired below can use it.
 */
let stopActivity: () => void = () => {}
const shutdown = new Shutdown({
  plan: () =>
    stopPlan({
      recordEnded: () => {
        if (!updateResume || !stoppingForUpdate) return
        try {
          hostUpdates.recordEnded(updateResume, { terminals: terminals.snapshot(), runs: commandRuns.runningSnapshot() })
        } catch (err) {
          console.error(`[agent-host] could not list the terminals and commands an update ends: ${errorMessage(err)}`)
        }
      },
      handOverViews: () => {
        // Only an update's stop: the next host starts at once, with the same app views. Any other stop closes them
        if (stoppingForUpdate) apps.handOverViews()
      },
      terminals,
      commands: commandRuns,
      updates,
      agentVersions,
      sleeper,
      compaction: { stop: () => mgr.context.stop() },
      mailDelivery: hostMailbox.delivery,
      stopActivity: () => stopActivity(),
      stops: { settled: () => stopsSettled() },
      git: { stopAll: () => stopGitChildren() },
      links,
      apps: apps.externalApps,
      sessions: mgr.tenure,
      appChanges: apps.appChanges,
      themes,
      inlineViews: apps.inlineViews,
      views: apps.views,
      server,
      store,
    }),
  log: (line) => console.error(line),
  stopLog,
  exit: (code) => process.exit(code),
  pid: process.pid,
  // Whether the system is ending, asked as the leave begins, whichever way it began (#1397). Nothing where it cannot say (`undefined`)
  beforeLeave: () => askSystem(),
})

start.at('listen')
await raceTimeout(elevation, 3_000, undefined)
try {
  port = await server.listen()
} catch (err) {
  console.error(`\n[agent-host] failed to start\n${(err as Error).message}\n`)
  process.exit(1)
}

start.at('ready')
// This line is parsed by the supervisor (the path through which port and token are handed off)
hostStdout.line(JSON.stringify({ ready: true, port, token, db: dbPath }))
// On Windows every stop reads the process table: its reader is started now, once the host is ready, and not at the first
// stop, when a starved machine takes 2-3 s to start it (#2178). Only the long-lived host keeps one; a tool or a test reads once
warmProcessTable()
/*
 * That this host takes the keeper's stop lines on its stdin (#1895 step 3), so "Apply now" may stop it for an update through
 * the keeper. Said in the shape keepers of earlier builds read (`swap.stopsForUpdate`; this build's keeper takes any `swap`
 * line as the same), and `keepsAgents: false` for the windows of beta.40 to 52, which still show what a swap would cost
 */
if (launch.underKeeper) hostStdout.line(JSON.stringify({ swap: { keepsAgents: false, stopsForUpdate: true } }))
/*
 * User-folder apps become projects in place (#1141, user-app-adoption.ts) once this host is ready: a host failing before
 * ready never leaves copies marked as moved behind it. One that appears later (an approved MCP server) follows.
 */
setTimeout(() => {
  apps.adoption.run().catch((e: Error) => console.error(`[apps] moving user-folder apps into projects failed: ${e.message}`))
  apps.adoption.watch()
}, 0)
/*
 * The mailbox's delivery and its sweep (retention among them) start once the host is ready: by now the host this one replaced
 * is gone, so only one host delivers (§4.2). The sweep is delivery's own, every 60 s.
 */
setTimeout(() => {
  // What an older build left (§6.3, §9.5): its pending thread mail moves, its report marks and tasks come in step, then delivery starts
  hostMailbox.afterReady()
  // What the folder move could not do, or kept both copies of, reaches the person once; its waits are taken back once it finishes
  if (folderMove.kind === 'moved') withdrawFolderMoveNotices(store.mailbox, () => hostMailbox.mailbox.announce())
  if (folderMove.kind === 'moved' || folderMove.kind === 'blocked') {
    for (const n of folderMove.notices) hostMailbox.mailbox.notice(PERSON, { body: n.body, facts: n.untilMoved ? { folderMove: true } : {}, dedupeKey: n.key })
  }
}, 0)
/*
 * Once right after startup, and then every 6 hours (issue #43). **After listen**: the result goes
 * out as a broadcast, and right after startup is exactly when a new version is most likely to have
 * shipped while the app was closed. People leave this app open for days, so the recurring check
 * is still needed.
 */
updates.start()
// A host a linked hub installed brings this machine's desktop copy to its own version (#1736): the hub's update has none
if (hostUpdates.copyFollowsHost({ entry: process.argv[1], hubInstall: join(dataRoot(), 'remote'), swapMayPrompt: copySwapMayPrompt() })) {
  void updates.followHost()
}
// The linked machines (#82): each opens its ssh link in the background and reports through `machine_status`
links.start()
// The installed agent CLIs are read now and every ten minutes (#297); a window gaining focus asks too
agentVersions.start()
// Idle sessions go to sleep from now on (#568); the clock of each starts here for this host
sleeper.start()
// A session at rest over the lower share is compacted before its next turn (#1451)
mgr.context.start()
// Off until its switch file appears; reading the switch is one check a minute
memoryProbe.start()

void mgr.launches.refreshToolDefinitions()

/*
 * The activity report the keeper's idle rule reads (#280, keeper-link.ts). Only under a keeper:
 * stdout is otherwise the ready line's alone.
 */
if (launch.underKeeper) {
  stopActivity = hostUpdates.activityReport(activity, hostStdout.line)
}

/*
 * Every way of ending, wired to the one shutdown (lifecycle/endings.ts): signals (and one held
 * while starting), a crash, the parent's pipe with `--watch-parent`, `host.stop`, and the stop line on
 * the control channel.
 */
start.at('endings')
const endings = wireEndings({
  proc: process,
  signals,
  leave: () => void shutdown.leave(),
  force: (why) => shutdown.force(why),
  record: crashRecorder(join(dirname(dbPath), 'host-errors.log'), (line) => console.error(line)),
  stdin: process.stdin,
  watchParent: values['watch-parent'] === true,
  log: (line) => console.error(line),
})
stopNow = endings.stopAsked
if (stopAsked) stopNow()

start.done()
