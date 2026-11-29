import { takeLaunchEnv } from './lifecycle/launch-env.js'
import { readHandedToken } from './lifecycle/handed-token.js'
import { StartSequence, refuse } from './lifecycle/start.js'
import { parseArgs } from 'node:util'
import { randomBytes } from 'node:crypto'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { mkdirSync, readFileSync, writeSync } from 'node:fs'
import { APP_VERSION, errorMessage, PROTOCOL_VERSION, RESERVED_APP_IDS, type HostHandover, type HostLogon, type NormalizedEvent, type SessionInfo, type ToolName } from '@cc/protocol'
import { hostBuild, startActivityReport } from './keeper-link.js'
import { activityCounts, inTurn, updateAtRest as updateAtRestOf, type ActivitySnapshot } from './idle.js'
import { chooseDataDir, dataRoot, keepDataFolderPrivate, migrateLegacyDataDir, privateDataFolderFor } from './data-dir.js'
import { DEFAULT_ALLOWED_ORIGINS, HostServer, parseAllowedOrigins } from './transport/server.js'
import { deriveHttpSecret } from './transport/http.js'
import { recordViewHandover, restoreViewHandover } from './view-handover.js'
import { ViewHost } from './views/view-host.js'
import { attachInlineViews } from './inline-views.js'
import { OriginPorts, parsePortBook, type PortBook } from './views/origin-ports.js'
import { UserAppAdoption, adoptedProjectOf, adoptedUserApp } from './user-app-adoption.js'
import { SessionManager } from './sessions/manager.js'
import { MailPerson, personSessions } from './mail/person.js'
import { hostMail, mailSessionsOf } from './mail/host-mail.js'
import { PERSON } from './mail/address.js'
import { mailPeers } from './links/mail-peers.js'
import { recordStartingHub } from './sessions/hub-preset.js'
import { MemoryGate } from './sessions/memory-gate.js'
import { commandsFor } from './sessions/centralu-tools.js'
import { readAppFlag } from './sessions/app-access.js'
import { Store, StoreTooNewError } from './dev-services/store.js'
import { createAdapters } from './adapters/registry.js'
import { createRpcHandler } from './rpc.js'
import { ExternalApps } from './apps/external/runtime.js'
import { storeRunLedger } from './app-run-ledger.js'
import { storePermissionBook } from './app-permission-book.js'
import { runtimeViewSource } from './app-view-source.js'
import { onExternalAppListChanged } from './app-list-events.js'
import { UpdateApplyBroker } from './update-apply.js'
import { broadcastAppChanges, broadcastAppRuns } from './app-change-events.js'
import { ThemeFiles } from './themes.js'
import { TerminalService } from './dev-services/terminal.js'
import { CommandRunner } from './dev-services/commands.js'
import { ensureToolPath } from './env-path.js'
import { hubUpdatesMachines, realUpdateService } from './updates.js'
import { copyFollowsHost, installsByDefault, updateSwitches } from './update-switches.js'
import { copySwapMayPrompt, familyOf, installedCopyPath } from './os.js'
import { AgentVersionService } from './agent-versions.js'
import { signInRecheckFor, ToolSignIns } from './tool-sign-ins.js'
import { parseSleepSetting, SessionSleeper, sleepOverrideFrom, storedSleepSetting } from './sessions/sleep.js'
import { acquireInstanceLock, lockConflictMessage } from './dev-services/instance-lock.js'
import { markOwnChildren } from './dev-services/strays.js'
import { hostLogPath, startupBanner, teeStderrToFile } from './log-file.js'
import { hostDrain } from './drain.js'
import { HostRequests } from './host-requests.js'
import { DevTabs } from './transport/dev-tabs.js'
import { credentialsReport, readCredentialFile, UsedCredentials, usedEvent, type FullCredential, type KeyCredential } from './lifecycle/serve-credentials.js'
import { UsedCredentialsFile, usedCredentialsPath } from './lifecycle/used-credentials-file.js'
import { realOs } from './os/real.js'
import { assistantFolderMove, moveAssistantFolders, stoppedNotice, withdrawFolderMoveNotices, type MoveOutcome } from './lifecycle/folder-move.js'
import { createStopGate } from './lifecycle/stop-gate.js'
import { stopGitChildren } from './dev-services/git-exec.js'
import { stopsSettled, warmProcessTable } from './os/kill-tree.js'
import { Gate } from './lifecycle/gate.js'
import { Shutdown, stopPlan } from './lifecycle/shutdown.js'
import { crashRecorder, holdSignals, wireEndings } from './lifecycle/endings.js'
import { SystemEndNotice, askSystemStopping } from './lifecycle/system-end.js'
import { clearStoppedMark, markQuit, takeSystemEnd, updateResumeFolder, writeSystemEnd } from './lifecycle/stopped-mark.js'
import { recordUpdateEnded } from './lifecycle/update-resume.js'
import { restartEnded } from './lifecycle/update-ended.js'
import { bridgeAddress, ControlChannel, viewPort } from './keeper-control.js'
import { endHeld } from './lifecycle/keeper-held.js'
import { keeperHeldIo } from './keeper/children-client.js'
import { installScript, remoteRuntime } from './links/install.js'
import { Links } from './links/links.js'
import { hubOffer } from './links/hub-settings.js'
import { linkedSessions } from './links/linked-sessions.js'
import { linkedViews } from './links/linked-views.js'
import { Router } from './links/router.js'
import { hubSelfId } from './links/self-id.js'
import { linkDepsFor, storeProjectOrder } from './links/stored.js'
import { LinkedHubs } from './links/linked-hubs.js'
import { reverseCalls } from './links/reverse-calls.js'
import { LinkedApps } from './links/linked-apps.js'
import { appsBackNotice, appsBackOn, appsPeers, hubAppCalls, linkedNotices, machineAppCalls } from './links/apps-across.js'
import { projectsHome } from './dev-services/project-folder.js'
import { flagSetting } from './dev-services/store/settings.js'
import { joinWorkJob, workJobLine, workJobWanted } from './lifecycle/work-job.js'
import { PtyBroker, brokerPtyModule, personOpener } from './dev-services/broker-pty.js'
import { detectToken } from './elevation.js'
import { raceTimeout } from './timing.js'

/**
 * Agent Host entry point.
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
 * host's work: their broker is started first, so it is outside the job (dev-services/broker-pty.ts). Asked now, so the
 * PowerShell it takes runs while the store opens; awaited at `work job`, before anything else is started.
 */
let ptyBroker: PtyBroker | null = null
if (workJobWanted()) {
  try {
    ptyBroker = PtyBroker.start()
  } catch (err) {
    // Terminals then start in the host, inside the job: they work, but what is started there ends with the host
    console.error(`[agent-host] ${(err as Error).message}; terminals start in the host`)
  }
}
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
 * swap fails and the host it runs keeps serving, untouched. The reason goes to stdout too, written at once: that keeper
 * puts the last plain lines its standby printed into the reason a failed start check gives, so the earlier window's bar
 * says to quit.
 */
if (values.standby) {
  const reason = 'not standing by: this build does not swap hosts; quit Centralu completely to run it'
  console.error(`[agent-host] ${reason}`)
  writeSync(1, `${reason}\n`)
  process.exit(1)
}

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
function defaultDbPath(): string {
  const { dir, legacy } = chooseDataDir()
  movedNote = legacy && migrateLegacyDataDir(legacy, dir) ? `[agent-host] data folder moved: ${legacy} -> ${dir}` : null
  mkdirSync(dir, { recursive: true })
  // Pins attachments, the Assistant home, and worktrees to all live under here (dev and prod diverge)
  process.env.CC_DATA_DIR = dir
  return join(dir, 'store.db')
}
const dbPath = values.memory ? ':memory:' : (values.db ?? defaultDbPath())
// What this host starts carries its mark from here on, the one the leftover finder knows it by (#1898)
markOwnChildren(dbPath)
/*
 * The data folder is its owner's only (#838), before the store or the log opens a file in it. Only the data folder
 * itself: a `--db` elsewhere (a test's temp folder, a folder of the person's) is left as it is.
 */
const privateFolder = privateDataFolderFor(dbPath)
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
/*
 * What the host opens for the person stays outside its work job (lifecycle/work-job.ts): on Windows the terminal broker,
 * which is outside the job, starts it (Antigravity's sign-in page, review of #1685). Without a broker there is no job of
 * the host's either (or terminals start in the host too, and so does this)
 */
const adapters = createAdapters({ ...personOpener(ptyBroker), claudeUserSettings: !values['without-user-settings'] })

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

/*
 * Moving sessions to a newly installed agent CLI (#297) hears every session event: a session that just said something
 * is not quiet yet. Declared ahead of the manager, whose events can start before the service below exists.
 */
const versionsRef: { current?: AgentVersionService } = {}
// Putting idle sessions to sleep (#568) hears every session event too: a session that said anything is not quiet
const sleeperRef: { current?: SessionSleeper } = {}
/*
 * A turn that found its tool signed out tells every window's tool line at once, and holds the mail to that tool's sessions until a detect
 * finds it signed in, the host's own every few minutes while some waits (tool-sign-ins.ts, #2445); the manager it asks is made below
 */
const signIns: ToolSignIns = new ToolSignIns(
  (e) => events.push(e),
  (sessionId): ToolName | undefined => mgr.sessionInfo(sessionId)?.tool,
  signInRecheckFor({ sessions: (): SessionInfo[] => mgr.listSessions(), adapters, mail: () => mgr.mail.hooks }),
)
/*
 * The manager is told the host's own address as a function: the bridge of an adapter that cannot
 * attach a tool in-process connects back through it, and the port is only known after listen().
 */
let port: number | undefined
const mgr = new SessionManager(
  store,
  adapters,
  (e) => {
    events.push(e)
    versionsRef.current?.observe(e)
    sleeperRef.current?.observe(e)
    signIns.observe(e)
  },
  (sessionId) => bridgeAddress(launch.frontDoor, port, token, sessionId),
  {
    ...(updateResume ? { updateResume } : {}),
    // The last host recorded that the system was ending (#1397)
    ...(systemEnd ? { systemEnd } : {}),
    signIns,
  },
)
// A new project's default home is this machine's ~/Centralu (#515); wired here, never in tests
mgr.projectCreation.useProjectsHome(() => projectsHome())
// New agent sessions start only while the machine has memory for them (#686); wired here, in tests only where it is the subject
// exp/skill-sessions only: a measuring machine with less free memory than the floor lowers it, or no child ever starts
const expFloor = Number(process.env.CENTRALU_EXP_MEMORY_FLOOR)
mgr.useMemoryGate(new MemoryGate(expFloor > 0 ? { floor: expFloor } : {}))
/*
 * The external app runtime (M4 A). Startup **only scans** — an app process starts only the first
 * time it is needed (performance budget: zero app processes at idle, even with 5 apps installed).
 * The data folder is the one defaultDbPath above pinned via CC_DATA_DIR — dev and the packaged app
 * diverge here.
 */
// An app's "changed" broadcast is collected per app — even if an open view's re-read becomes a loop, it never exceeds 4 per second per app (app-change-events.ts)
const appChanges = broadcastAppChanges(events.push)
// The run panel's signal is collected separately — a chain started by a read-only tool is reported too, but never wakes a view (app-change-events.ts)
const appRunChanges = broadcastAppRuns(events.push)
const externalApps = new ExternalApps({
  projects: () => store.projects.projectRoots(),
  dataRoot: dataRoot(),
  reservedIds: RESERVED_APP_IDS,
  // The run record (A-6) — the store fills in the shape the runtime declared. The runtime does not know Store
  runs: storeRunLedger(store),
  // The answer to a capability approval (D-4) — the same flip. An answer given once remains even after the host restarts
  permissions: storePermissionBook(store),
  // Every time a non-read-only call that reached the app ends — the signal for an open view to re-read (the UI store carries this to AppFrame's changeSignal)
  emitChanged: appChanges.emit,
  // Every time an entry visible in the run panel starts or ends — the signal for the run panel to re-read (the UI store carries this to RunsPanel)
  emitRunsChanged: appRunChanges.emit,
  // Even if the app folder changes, if the building session is mid-turn it waits until the turn ends (C-4) — the manager tells the runtime when the turn ends
  builderBusy: (ref) => mgr.appSessions.builderBusy(ref),
  // Whether the person shares a project app with their other projects (#371 part A) — read fresh, like trust
  shared: (ref) => readAppFlag(store.settings, 'shared', ref),
  // A project app the person turned off on this computer (#1938) — read fresh, like trust
  off: (ref) => readAppFlag(store.settings, 'off', ref),
  // A user-folder app registered as a project in place is that project's root app now (#1141)
  adoptedUserApp: (appId, dir) => adoptedUserApp(store, appId, dir),
  adoptedProjectOf: (appId) => adoptedProjectOf(store, appId),
})
externalApps.refresh()
// An app's place or status changed (A-8) — the sidebar and the fixed view re-read apps.list
onExternalAppListChanged(externalApps, () => events.push({ type: 'external_apps_changed' }))
/*
 * A project's app used from another machine (#1938, docs/plans/remote-hub.md §13): the apps of the hosts this one links,
 * and of the hub that started a session here, reached by the session's own app path. Their hosts are wired below
 */
const linkedApps = new LinkedApps()
// Attaches apps to a session (A-5) — the manager and the runtime know nothing about each other; this is where they are wired together
mgr.apps.useExternalApps(externalApps, { linked: linkedApps })
/** A project's name here, as a linked host's session reads it beside its app (#1938) */
const projectNameHere = (id: string): string => store.projects.listProjects().find((p) => p.id === id)?.name ?? id
/*
 * User-folder apps become projects in place (#1141): each one, once, with what was kept under its old key carried to its
 * new one, and the sessions this manager already loaded moved with it. It runs once this host is ready (below).
 */
const userAppAdoption = new UserAppAdoption({
  rt: externalApps,
  store,
  sessionsMoved: (ids, projectId) => mgr.sessionsMovedToProject(ids, projectId),
  changed: () => events.push({ type: 'projects_changed' }),
})
/*
 * The mailbox (docs/plans/mailbox.md, M3a): messages addressed to parties, the reach and the one hold, the turns and guards, the delivery that
 * wakes a receiver with its mail and the version-1 tool mapped onto the message service. Delivery starts once the host is ready (below).
 */
const hostMailbox = hostMail(store, mailSessionsOf(mgr, () => commandsFor('assistant').includes('mail')), { hostId: hubSelfId(store) })
const mailDelivery = hostMailbox.delivery
mgr.mail.useMail(hostMailbox.hooks)
// The person's side of the mailbox (§12, M3a-person): the window reads and writes the message tables through the host's one message service
const mailPerson = new MailPerson(hostMailbox.service, store.mailbox, mailDelivery, {
  session: personSessions((id) => {
    const s = mgr.sessionInfo(id)
    return s ? { name: s.name, state: s.state } : undefined
  }, hostMailbox),
  projectLabel: (projectId) => hostMailbox.reach.projectLabel(projectId),
  untrusted: (projectId) => hostMailbox.reach.untrusted(projectId),
  // A session's turn on a chain, from the turn records while the session is in a turn: the session Mark done and Drop tell, though they stop nothing (C12)
  turnOn: (id) => {
    const s = mgr.sessionInfo(id)
    const turn = s && inTurn(s.state) ? hostMailbox.turns.current(id) : undefined
    return turn && { work: turn.messageId ?? turn.starter }
  },
  tellsNow: (id) => mgr.mail.tellsMailNow(id),
  tell: (id, text) => mgr.mail.tellMailNow(id, text),
  across: hostMailbox.across,
})
hostMailbox.service.onChange((c) => events.push(mailPerson.changeEvent(c)))
// A session's watches changed (#1324): its header lists them again
hostMailbox.watches.onChange((sessionId) => events.push({ type: 'watches_changed', sessionId }))
// Terminal and command output can arrive before the server exists: a restarted one writes as it starts (HO11, lifecycle/gate.ts)
const terminals = new TerminalService(screens.push, ptyBroker ? brokerPtyModule(ptyBroker) : undefined)
// Runner for frequently used commands (#60) — its output rides the same frame lane as the terminal
const commandRuns = new CommandRunner(screens.push)
// The terminals and Run commands a linked hub's update ended come back (#1902), before any screen asks for them
restartEnded(mgr.tenure.takeUpdateEnded(), {
  projectFolders: new Set(store.projects.listProjects().map((p) => mgr.cwdOfProject(p.id))),
  terminals,
  runs: commandRuns,
  log: (line) => console.error(line),
}, realOs())
/*
 * The update check is done by **the host** — not by the launcher (issue #43).
 *
 * The launcher has the same code, but what runs there is the copy **already installed** on the
 * user's machine, and the beta.1 copy has a broken version comparison (#42). That defect cannot be
 * fixed retroactively: the thing that would have to notice it was fixed is that exact broken
 * comparison. Checking here instead runs code shipped alongside the app itself, so it can never be
 * older than the app, and it skips the stale launcher entirely.
 *
 * Installing happens when the person clicks, or by itself with "Automatic updates" on (#352; on unless the person turned
 * it off, owner decision 2026-10-20), and then only once nothing is running; relaunching into the new build is the
 * window's step.
 */
// Both on for a person who never chose (2026-10-20); installing only in the person's desktop app: update-switches.ts
const installByDefault = installsByDefault({
  build: BUILD,
  startedBy: launch.startedBy,
  bundlePath: hostBuild(BUILD, launch.keeperSource).bundlePath ?? null,
  installedCopy: installedCopyPath(),
  env: process.env,
  family: familyOf(),
})
const { auto: autoUpdateCheck, autoApply: autoApplyUpdates } = updateSwitches(store.settings, { installByDefault })
// Custom themes are files in <data>/themes, watched so a hand edit shows up live (#312, themes.ts)
const themes = new ThemeFiles(join(dataRoot(), 'themes'), () => events.push({ type: 'themes_changed' }))
await themes.start().catch((e: Error) => console.error(`[themes] the themes folder is unavailable: ${e.message}`))

const updates = realUpdateService((status) => events.push({ type: 'update_status', status }), {
  // A host from source never installs by itself, whatever is stored (#1501 review, `installsByItself`)
  build: BUILD,
  // On by default when nothing has been saved yet. Since the check is read-only and every failure
  // is swallowed, leaving it on costs nothing, while leaving it off traps **someone who never once
  // opens settings** on an old version forever — that person is exactly the one most likely to stay
  // stale.
  readAuto: autoUpdateCheck.read,
  writeAuto: autoUpdateCheck.write,
  readAutoApply: autoApplyUpdates.read,
  writeAutoApply: autoApplyUpdates.write,
})
mgr.useUpdates(updates)
/*
 * An agent's "Apply now" (#665): the windows are asked over the event stream and answer by RPC (update-apply.ts). The
 * server is made further down; it is only read once a call runs, after listen.
 */
const updateApply = new UpdateApplyBroker({ push: (e) => events.push(e), windows: () => server.clientCount })
mgr.useUpdateApply(updateApply)
/*
 * The installed agent CLIs, and moving idle sessions onto them (#297). "Move idle sessions to a newly installed agent
 * CLI" is on unless the person turned it off (the owner's decision, 2026-10-05): a restart only happens when nothing in
 * the session would be lost, the conversation continues through resume, and a line in the conversation says so.
 */
const AUTO_APPLY_AGENT_VERSIONS_KEY = 'agents.autoApplyVersions'
const autoApplyAgentVersions = flagSetting(store.settings, AUTO_APPLY_AGENT_VERSIONS_KEY, true)
const agentVersions = new AgentVersionService({
  tools: () => [...adapters.values()].map((a) => ({ tool: a.tool, installedVersion: a.installedVersion?.bind(a) })),
  sessions: mgr,
  processes: mgr.processes,
  notes: mgr.sessionSettings,
  // Not listening yet: the first window asks
  publish: (status) => events.push({ type: 'agent_versions', status }),
  versionChanged: (tool) => mgr.toolQueries.forgetModels(tool),
  readAutoApply: autoApplyAgentVersions.read,
  writeAutoApply: autoApplyAgentVersions.write,
})
// A tool's own install and sign-in (#59) tell every window as they go: no RPC is waiting when a download ends
for (const a of adapters.values()) {
  a.setup?.onChange((setup) => events.push({ type: 'tool_setup', tool: a.tool, setup }))
  void a.setup?.checkUpdate?.()
}
versionsRef.current = agentVersions
mgr.useVersionHint((tool) => agentVersions.installedNow(tool))
/*
 * Idle sessions go to sleep (#568, sessions/sleep.ts): after 15 minutes by default ("Put idle sessions to sleep after",
 * saved as `agents.sleepAfterMinutes`, `off` for never). `CC_SLEEP_AFTER_MS` sets a shorter quiet period over the
 * setting, for probes and tests.
 */
const SLEEP_AFTER_KEY = 'agents.sleepAfterMinutes'
const sleeper = new SessionSleeper({
  sessions: mgr,
  processes: mgr.processes,
  canSleep: (tool) => !!adapters.get(tool)?.capabilities.sleep,
  readAfterMinutes: () => parseSleepSetting(store.settings.appSetting(SLEEP_AFTER_KEY)),
  writeAfterMinutes: (minutes) => store.settings.setAppSetting(SLEEP_AFTER_KEY, storedSleepSetting(minutes)),
  overrideMs: sleepOverrideFrom(process.env.CC_SLEEP_AFTER_MS),
})
sleeperRef.current = sleeper
if (process.env.CC_SLEEP_AFTER_MS) console.error(`[agent-host] idle sessions sleep after ${sleeper.afterMs() ?? 'never'} ms (CC_SLEEP_AFTER_MS)`)
// The escape hatch for the origin allow list — the rejection log states exactly the value to put
// here. An app view's proxy uses the same list too: only a parent able to connect over WebSocket
// can ever render a view
const allowedOrigins = parseAllowedOrigins(process.env.CC_HOST_ALLOWED_ORIGINS) ?? [...DEFAULT_ALLOWED_ORIGINS]
/*
 * App view hosting (M4 B-3). The document is read from the app by the external app runtime, the
 * origin method is decided by the manifest's `view.origin`, and an open view holds its app from
 * being shut down as idle (app-view-source.ts). The per-app origin port assignment table lives in
 * app_settings. The table never shrinks (origin-ports.ts). Giving a port that was once assigned to
 * a different app would let that app read someone else's browser storage.
 */
const VIEW_PORTS_KEY = 'apps.viewPorts'
/** The unreadable row last said (#384): every serve reads the book, and the row is said once until it changes */
let portBookSaid: string | null = null
function parseStoredPortBook(raw: string | null): PortBook | null {
  return parsePortBook(raw, (line) => {
    if (portBookSaid === raw) return
    portBookSaid = raw
    console.error(`[agent-host] app_settings.${VIEW_PORTS_KEY} ${line}`)
  })
}
const views: ViewHost = new ViewHost({
  secret: httpSecret,
  allowedOrigins,
  source: runtimeViewSource(externalApps),
  ports: new OriginPorts({
    load: () => parseStoredPortBook(store.settings.appSetting(VIEW_PORTS_KEY)),
    save: (book) => store.settings.setAppSetting(VIEW_PORTS_KEY, JSON.stringify(book)),
    update: (fn) => store.settings.updateAppSetting(VIEW_PORTS_KEY, (raw) => JSON.stringify(fn(parseStoredPortBook(raw)))),
  }),
  // Under the keeper, the front door's port: the address outlives this host (keeper-control.ts)
  hostPort: () => viewPort(launch.frontDoor, port),
  // A linked machine's views are served here too, their documents asked of that machine through the router (#82)
  remote: linkedViews((method, params) => router.handle(method, params)),
})
/*
 * An app view inside a conversation (M4 B-1). When a session's agent calls an app tool with a view,
 * the view opens under that card. Calls are heard through the manager's own attachment, and events
 * go out through the manager's record and broadcast path (inline-views.ts).
 */
const inlineViews = attachInlineViews(mgr.apps, externalApps, views)
/*
 * The views the previous host had open, if its stop was an update's (view-handover.ts). Before listen(), so the first
 * client to reconnect already finds them. Whoever started this host: the record is the data folder's, and one too old
 * is dropped here either way.
 */
try {
  const { restored, skipped } = restoreViewHandover(store.settings, views, inlineViews)
  if (restored + skipped > 0) console.error(`[agent-host] app views handed over: ${restored} restored, ${skipped} not`)
} catch (err) {
  console.error(`[agent-host] could not restore the app views handed over: ${(err as Error).stack ?? err}`)
}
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
 * Linked machines (#82, docs/plans/remote-hub.md): this host is the hub for its own UI, and reaches
 * the hosts of other machines the person linked, each over the person's own ssh. The router stands
 * in front of the RPC handler and sends a call that names another machine's session, project or
 * terminal there; every other call reaches the handler as before. With no machine linked it passes
 * everything through. The links start after listen (below), so a slow ssh never holds up the window.
 */
/** This computer's name as a linked machine shows who sent its session an instruction (`MacBook-Pro`, not `.local`) */
const hubName = (): string => hostname().replace(/\.local$/i, '') || 'a linked computer'
/*
 * The other side of the links (#550): the hubs linked to this host that let its sessions ask their projects, each called
 * back on the connection it offered on (`HostServer.call`). Made first: the links' `onOfferAnswered` wires them (`appsBackOn`)
 */
const hubs: LinkedHubs = new LinkedHubs({
  call: (client, method, params, opts) => server.call(client, method, params, opts),
  // A session a hub created here before it offered: recorded under it once it does (#2067)
  record: (sessionId, hub) => recordStartingHub(store.settings, sessionId, hub),
  settings: store.settings,
  machines: () => store.machines.listLinkedMachines().map((m) => m.id),
})
const links = new Links(linkDepsFor(store, {
  hub: { version: APP_VERSION, protocolVersion: PROTOCOL_VERSION, dev: BUILD === 'dev' },
  // The Assistant also hears a machine's events: a report it asked for waits on a turn there (#82 phase 4)
  broadcast: (e) => {
    events.push(e)
    mgr.linkedHost.observeLinked(e)
  },
  terminal: screens.push,
  installer: { runtime: remoteRuntime, script: installScript },
  log: (line) => console.error(line),
  // A child start_agent started on a machine names the session here that started it as its `askedBy` (#1038); the window draws it in that machine's project and points to it from that session (#1416)
  ownerOf: (sessionId) => mgr.linkedHost.remoteAgentParent(sessionId),
  /*
   * The reverse direction (#550, docs/plans/remote-hub.md §12.7): who this hub is, offered to a machine whose switch is
   * on, and the allowlist a machine's call is answered from (ask_project into this computer's projects, nothing else)
   */
  hubSelf: () => ({ id: hubSelfId(store), name: hubName() }),
  hubMail: true,
  // This hub's apps used by the agents its sessions started on a machine (#1938, §13.5)
  hubApps: true,
  // A machine that took this hub's mail at a connect hears what became of mail that crossed while it was away (#2067 review); the tasks it says never arrived are settled (#2289); a session whose app call a host refused while away hears it is back
  onOfferAnswered: appsBackOn(linkedApps, { hubs, answered: (machineId, lacks) => hostMailbox.across.offerAnswered(machineId, lacks) }),
  openTasks: (machineId) => hostMailbox.across.openTasksTo(machineId),
  // What the person asked for here and a machine did not do (#2330) reaches them as Centralu's notice in the Inbox
  tellPerson: (body, dedupeKey) => void hostMailbox.service.notice(PERSON, { body, facts: {}, dedupeKey }),
  // When agents compact, how deep and how many: this hub's settings govern the machines it links (#1376, #2621)
  hubSettings: () => hubOffer(mgr.prefs),
  // Automatic updates cover the linked machines too (#1508): one on an older release follows this hub's version; none starts while this host drains to stop
  autoUpdate: () => hubUpdatesMachines({ build: BUILD, current: APP_VERSION, autoApply: autoApplyUpdates.read(), draining: hostDrain.draining }),
  reverse: reverseCalls({
    allowed: (machineId) => store.machines.linkedMachineAsks(machineId),
    projects: () => mgr.projectsForMachines(),
    ask: (machine, params, signal, hold) => mgr.machineAsks.ask(machine, params, signal, hold),
    selfName: hubName,
    // Every session on a machine mails every session this hub reaches, and finds them (#2067, docs/plans/linked-mail.md §5 to §8)
    across: hostMailbox.across,
    apps: {
      calls: hubAppCalls(externalApps, {
        selfName: hubName,
        // The project a started agent works for: its parent's, from this hub's own record of it
        parentProject: (id) => {
          const parent = mgr.linkedHost.remoteAgentParent(id)
          return parent ? mgr.sessionProject(parent) : null
        },
        projectName: projectNameHere,
      }),
      notice: (machine, p) => mgr.apps.linkedNoticeIn(machine.id, p),
    },
  }),
}))
// Mail across linked machines (#2067 items 2 and 3): the machines this host links, and the hubs that link it
hostMailbox.across.usePeers(
  mailPeers({ hostId: hubSelfId(store), selfName: hubName, machines: links, parentOf: (id) => mgr.linkedHost.remoteAgentParent(id), hubs, settings: store.settings }),
)
// Work for a linked machine's sessions goes as tasks when it takes them (#1948 step 6)
mgr.useMachineTasks((id) => links.get(id)?.takesTasks)
mgr.useLinkedHubs(hubs)
// The hosts whose apps a session here uses (#1938): this hub's machines, and the hub that started a session here
linkedApps.usePeers(appsPeers({ machines: links, hubs, settings: store.settings }), appsBackNotice(hostMailbox.service, hubSelfId(store)))
mgr.apps.useLinkedNotices(linkedNotices({ machines: links, hubs }))
mgr.useHubName(hubName)
mgr.layout.useLinkedSessions((id) => links.knowsSession(id))
// Grid panels of a linked machine's apps are kept while that machine, and a project app's project, are known (#82)
mgr.layout.useLinkedApps({ linked: (id) => links.linked(id), projectMachine: (id) => links.projectMachine(id) })
// The Assistant reaches every linked machine's sessions too, each through its own machine (#82 phase 4)
mgr.useLinkedReader(linkedSessions(() => links.all(), (method, params) => router.handle(method, params)))
// The Assistant's list_machines reads the list Settings shows (#1220)
mgr.useMachineList(() => links.list())
// And changes them, behind the person's card where it matters (#1219)
mgr.useMachineOps(links)
// And the window's own calls, for its settings commands: the same router the window's socket reaches (#1219)
mgr.useWindowRpc((method, params) => router.handle(method, params))
/**
 * What is running right now, for the one idle rule (`hostBusy`, idle.ts). The keeper's idle exit,
 * the switch's question and applying an update when idle (#352) all read it through the activity
 * report. The session list carries what the rule reads besides the state: pending approvals and
 * questions, and background tasks (#290). Moving one session to a new agent CLI (#297) uses the
 * per-session rule instead (`sessionIdle`, through the manager).
 */
const activity = (): ActivitySnapshot => ({
  sessions: mgr.listSessions(),
  terminals: terminals.liveCount(),
  commandRuns: commandRuns.liveCount(),
})
/**
 * Whether the person's Automatic updates are on and the host is idle (#1509): applying an update then is what the host does by
 * itself, so the cards that guard it (an agent's `update_centralu` apply, a script's `updates.apply`) are not raised. `besides`
 * is the session asking, whose own turn is not counted (`hostBusyBesides`). Never while the host drains to stop
 */
const updateAtRest = (besides?: string): boolean =>
  updateAtRestOf({ automatic: autoApplyUpdates.read(), draining: hostDrain.draining, activity: activity(), ...(besides !== undefined ? { besides } : {}) })
mgr.useUpdateAtRest(updateAtRest)
/** The dev browser tabs the person trusted (transport/dev-tabs.ts); a `centralu serve` host has no dev browser tab to trust */
const devTabs = launch.startedByServe || launch.serveState ? undefined : new DevTabs()
/**
 * The limited credential's calls that wait for the person (#1405, host-requests.ts): raised while a window that shows
 * them is attached, run through the router once allowed, as a call this host serves (a drain before a stop refuses or cuts it)
 */
const requests: HostRequests = new HostRequests({
  emit: (e) => events.push(e),
  rpc: (method, params, ctx) => hostDrain.track(`request ${method}`, () => router.handle(method, params, ctx)),
  canShow: (): boolean => server.showsHostRequests(),
  // Which session a session credential's card says asked (#1405)
  sessionName: (sessionId) => mgr.sessionName(sessionId),
  ...(devTabs ? { devTabs } : {}),
})
/** The full credentials a socket said hello with on this host, for `host.credentials` once they are gone (#1405 review) */
const usedCredentials = new UsedCredentials()
/** And the file that keeps them across a restart of this host, beside `serve.json` (#1712); read back here, before any hello */
const usedCredentialsFile = launch.serveState ? new UsedCredentialsFile(usedCredentialsPath(launch.serveState, realOs()), usedCredentials, realOs()) : null
usedCredentialsFile?.load()
const router: Router = new Router({
  local: createRpcHandler(mgr, adapters, {
    signIns,
    // A deleted project gives back the user-folder app it had become, once the session archive cannot restore it (#1204)
    settleDeletedProjects: () => userAppAdoption.settle(),
    // And what a delete may do to the folder, for the dialog that asks (#1301)
    deleteOutlook: (projectId) => userAppAdoption.outlook(projectId),
    // A serve host's full credentials, for the hub's machine row between links (#1405, `host.credentials`)
    // And those a socket said hello with here that went since, before a hub could read them listed (#1405 review)
    serveCredentials: (nonce) => {
      if (!launch.serveState) return null
      // What another host of this folder wrote since this one started (a swap's overlap, #1712)
      usedCredentialsFile?.refresh()
      // A record of a credential that serve.json no longer names is noted withdrawn, and dropped a week after (#1712)
      const settle = (listed: readonly { id: string; verifier?: string; publicKey?: string }[]) => (usedCredentialsFile ? usedCredentialsFile.settle(listed) : usedCredentials.settle(listed, Date.now()))
      return credentialsReport(launch.serveState, (f) => readFileSync(f, 'utf8'), usedCredentials, nonce, settle)
    },
    themes,
    terminals,
    updates,
    agentVersions,
    sleeper,
    commands: commandRuns,
    externalApps,
    views,
    inlineViews,
    machines: links,
    stopHost: launch.startedByServe && !launch.underKeeper ? (o) => stopFromRequest(o) : undefined,
    // `host.stop {ifIdle}`: the check and the refusal of new calls in one step (#1224, lifecycle/stop-gate.ts)
    stopGate: launch.startedByServe && !launch.underKeeper ? createStopGate({ drain: hostDrain, activity: () => activityCounts(activity()) }) : undefined,
    // A sign-in's serve says it waits to take over, or gave up (#1224): kept for every hello, and told to who is connected
    systemEnding: systemEndingTold,
    ...(devTabs ? { devTabs } : {}),
    handover: (h) => {
      handover = h
      server.broadcast({ type: 'host_handover', handover: h })
    },
    activity: () => activityCounts(activity()),
    updateApply,
    hubs,
    mailAcross: hostMailbox.across,
    // This machine's project apps used by its hub's sessions (#1938)
    appsAcross: { calls: machineAppCalls(externalApps, { projectName: projectNameHere }), notice: (hub, p) => mgr.apps.linkedNoticeIn(hub.id, p) },
    mail: mailPerson,
    watches: hostMailbox.watches,
    requests,
  }),
  machines: () => links.all(),
  order: storeProjectOrder(store),
})
/*
 * Whether this host runs with administrator rights (#702), for every hello: asked once, while the rest starts, and
 * awaited before the server listens (a few tens of milliseconds for `whoami` on Windows, bounded), so the first hello
 * a hub gets already says it. A hello carries nothing only if `whoami` did not answer within the bound
 */
let elevated: boolean | null = null
// And on Windows which logon it runs in (#1224): one `whoami` answers both
let logon: HostLogon | null = null
/** What a serve in the person's Windows sign-in last said about taking over from this host (#1224, `host.handover`) */
let handover: HostHandover | null = null
const elevation = detectToken().then((t) => {
  elevated = t.elevated
  logon = t.logon
  if (t.elevated) console.error('[agent-host] this host runs with administrator rights (an elevated token, or root): so does every agent it starts')
  if (t.logon === 'network') {
    console.error(
      '[agent-host] this host runs in a network logon (started over ssh), not in the Windows sign-in: Git here cannot use a sign-in saved in Windows Credential Manager',
    )
  }
})
/**
 * A full credential, or a hub's key entry (#1711), is about to be let in (#1712): its first use on this host is written down in the file, then the
 * hubs linked to it are told at once, over their open links and without waiting for them. A hub whose link is down reads
 * it at its next `host.credentials` (the file is read back by a restarted host)
 */
function onFullHello(c: FullCredential | KeyCredential): void {
  const first = usedCredentials.saw(c)
  if (!first) return
  usedCredentialsFile?.add(first)
  server.tellHubs(usedEvent(first))
}
/** Where a `centralu serve` host's full credentials are (#1405), when it is one */
const serveState = launch.serveState
const server = new HostServer({
  port: Number(values.port),
  ...(launch.startedByServe ? { servedBy: 'serve' as const } : {}),
  token,
  /*
   * A `centralu serve` host that takes verifiers (#1405): what it was handed is its key, and the full credentials are
   * the ones serve.json names, read at each hello (lifecycle/serve-credentials.ts)
   */
  ...(serveState
    ? { fullCredentials: () => readCredentialFile(serveState, (f) => readFileSync(f, 'utf8')), onFullHello: (c: FullCredential | KeyCredential) => onFullHello(c) }
    : {}),
  // What a hub's key pairing signs as this host's address under a keeper: the front door's, not the inner port (#1711)
  ...(launch.frontDoor !== undefined ? { frontDoor: launch.frontDoor } : {}),
  allowedOrigins,
  onRpc: router.handle,
  // A limited call that cannot be undone waits for the person's card (#1405)
  onAsk: (method, params, from, signal): Promise<unknown> => requests.ask(method, params, from, signal),
  ...(devTabs ? { devTabs } : {}),
  // What a conditional right reads of this host (method-rights.ts): an idle update of a machine that follows this hub (#1508), and whether applying an update is what Automatic updates would do now (#1509)
  rightsHost: { followsHub: (machineId) => links.followsHub(machineId), updateAtRest: () => updateAtRest() },
  // A card nobody can see is withdrawn once no window shows them for a while (host-requests.ts)
  onShowing: (count) => requests.showingChanged(count),
  // A session credential names one of this host's sessions, or it is refused at hello (#1405)
  knowsSession: (sessionId) => mgr.hasSession(sessionId),
  // A window's connection ended: the pinned views it leased wait for a claim, then close (#392, view-host.ts)
  onClientGone: (client) => {
    views.holderGone(client)
    // The folders only that window had open stop being watched (#842 item 6)
    mgr.files.forgetWatchHolder(client)
    // A window told to relaunch closing is its relaunch; one that had not answered is one less to wait for (#665)
    updateApply.clientGone(client)
    // A hub that offered on that connection is not reachable until it offers again (#550)
    hubs.gone(client)
  },
  // Every HTTP route sits behind this secret (transport/http.ts)
  http: { secret: httpSecret, routes: views.routes },
  // Which build this is and where it came from, in every hello_ok (#280, keeper-link.ts)
  build: hostBuild(BUILD, launch.keeperSource),
  // Whether it runs with administrator rights, for a hub linked to it (#702); asked once below
  elevated: () => elevated,
  // Which Windows logon it runs in, for a hub linked to it (#1224); asked with the elevation
  logon: () => logon,
  handover: () => handover,
  // The turns this host continued after an update cut them, for a linked hub's callers (#1618)
  updateContinued: () => mgr.tenure.updateContinued(),
  // A stop that drains first waits for running RPCs, within a bound (`host.stop {ifIdle}`, drain.ts)
  drain: hostDrain,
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
          recordUpdateEnded(updateResume, { terminals: terminals.snapshot(), runs: commandRuns.runningSnapshot() })
        } catch (err) {
          console.error(`[agent-host] could not list the terminals and commands an update ends: ${errorMessage(err)}`)
        }
      },
      handOverViews: () => {
        // Only an update's stop: the next host starts at once, with the same app views. Any other stop closes them
        if (!stoppingForUpdate) return
        try {
          const n = recordViewHandover(store.settings, views, inlineViews)
          if (n > 0) console.error(`[agent-host] ${n} open app views handed over to the next host`)
        } catch (err) {
          console.error(`[agent-host] could not hand the open app views over: ${(err as Error).stack ?? err}`)
        }
      },
      terminals,
      commands: commandRuns,
      updates,
      agentVersions,
      sleeper,
      compaction: { stop: () => mgr.stopSelfCompaction() },
      mailDelivery,
      stopActivity: () => stopActivity(),
      stops: { settled: () => stopsSettled() },
      git: { stopAll: () => stopGitChildren() },
      links,
      apps: externalApps,
      sessions: mgr.tenure,
      appChanges,
      themes,
      inlineViews,
      views,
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
console.log(JSON.stringify({ ready: true, port, token, db: dbPath }))
// On Windows every stop reads the process table: its reader is started now, once the host is ready, and not at the first
// stop, when a starved machine takes 2-3 s to start it (#2178). Only the long-lived host keeps one; a tool or a test reads once
warmProcessTable()
/*
 * That this host takes the keeper's stop lines on its stdin (#1895 step 3), so "Apply now" may stop it for an update through
 * the keeper. Said in the shape keepers of earlier builds read (`swap.stopsForUpdate`; this build's keeper takes any `swap`
 * line as the same), and `keepsAgents: false` for the windows of beta.40 to 52, which still show what a swap would cost
 */
if (launch.underKeeper) console.log(JSON.stringify({ swap: { keepsAgents: false, stopsForUpdate: true } }))
/*
 * User-folder apps become projects in place (#1141, user-app-adoption.ts) once this host is ready: a host failing before
 * ready never leaves copies marked as moved behind it. One that appears later (an approved MCP server) follows.
 */
setTimeout(() => {
  userAppAdoption.run().catch((e: Error) => console.error(`[apps] moving user-folder apps into projects failed: ${e.message}`))
  userAppAdoption.watch()
}, 0)
/*
 * The mailbox's delivery and its sweep (retention among them) start once the host is ready: by now the host this one replaced
 * is gone, so only one host delivers (§4.2). The sweep is delivery's own, every 60 s.
 */
setTimeout(() => {
  // A tool the host before this one held mail for is held until its detect answers, before delivery starts (tool-sign-ins.ts)
  void signIns.checkAtStart(adapters.keys())
  // What an older build left (§6.3, §9.5): its pending thread mail moves, its report marks and tasks come in step, then delivery starts
  hostMailbox.afterReady()
  // What the folder move could not do, or kept both copies of, reaches the person once; its waits are taken back once it finishes
  if (folderMove.kind === 'moved') withdrawFolderMoveNotices(store.mailbox, () => hostMailbox.service.announce())
  if (folderMove.kind === 'moved' || folderMove.kind === 'blocked') {
    for (const n of folderMove.notices) hostMailbox.service.notice(PERSON, { body: n.body, facts: n.untilMoved ? { folderMove: true } : {}, dedupeKey: n.key })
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
if (copyFollowsHost({ build: BUILD, startedBy: launch.startedBy, env: process.env, entry: process.argv[1], hubInstall: join(dataRoot(), 'remote'), swapMayPrompt: copySwapMayPrompt(), family: familyOf() })) {
  void updates.followHost()
}
// The linked machines (#82): each opens its ssh link in the background and reports through `machine_status`
links.start()
// The installed agent CLIs are read now and every ten minutes (#297); a window gaining focus asks too
agentVersions.start()
// Idle sessions go to sleep from now on (#568); the clock of each starts here for this host
sleeper.start()
// A session at rest over the lower share is compacted before its next turn (#1451)
mgr.startSelfCompaction()

void mgr.launches.refreshToolDefinitions()

/*
 * The activity report the keeper's idle rule reads (#280, keeper-link.ts). Only under a keeper:
 * stdout is otherwise the ready line's alone.
 */
if (launch.underKeeper) {
  stopActivity = startActivityReport(
    activity,
    // The same stream as the ready line, so the two keep their order
    (line) => void process.stdout.write(`${line}\n`),
  )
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
