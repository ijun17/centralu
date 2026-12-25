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
import { assemble, link, type AssembleDeps } from './assembly.js'
import { PERSON } from './kernel/address.js'
import { Store, StoreTooNewError } from './dev-services/store.js'
import { createAdapters } from './adapters/registry.js'
import { wire as wireTerminal } from './terminal/index.js'
import { ensureToolPath } from './env-path.js'
import { copySwapMayPrompt } from './os.js'
import { acquireInstanceLock, lockConflictMessage } from './dev-services/instance-lock.js'
import { hostLogPath, startupBanner, teeStderrToFile } from './log-file.js'
import { hostDrain } from './drain.js'
import { realOs } from './os/real.js'
import { assistantFolderMove, moveAssistantFolders, stoppedNotice, withdrawFolderMoveNotices, type MoveOutcome } from './lifecycle/folder-move.js'
import { runGit, stopGitChildren } from './dev-services/git-exec.js'
import { stopsSettled, warmProcessTable } from './os/kill-tree.js'
import { Gate } from './lifecycle/gate.js'
import { Shutdown, stopPlan } from './lifecycle/shutdown.js'
import { nodeOfTheShell } from './lifecycle/shell-node.js'
import { crashRecorder, holdSignals, wireEndings } from './lifecycle/endings.js'
import { SystemEndNotice, askSystemStopping } from './lifecycle/system-end.js'
import { clearStoppedMark, markQuit, takeSystemEnd, updateResumeFolder, writeSystemEnd } from './lifecycle/stopped-mark.js'
import { ControlChannel } from './transport/keeper-control.js'
import { joinWorkJob, workJobLine, workJobWanted } from './lifecycle/work-job.js'
import { raceTimeout } from './timing.js'

const start = new StartSequence()

start.at('launch variables')
const launch = takeLaunchEnv()
const terminalModule = wireTerminal()
if (workJobWanted()) terminalModule.startBroker((line) => console.error(`[agent-host] ${line}`))
const workJob = joinWorkJob()
const handedToken = launch.tokenOnStdin
  ? await readHandedToken(process.stdin).catch((e: Error) => {
      console.error(`[agent-host] the launcher did not hand over the token: ${e.message}`)
      process.exit(1)
    })
  : launch.token

declare const __CC_BUILD__: string | undefined
const BUILD = typeof __CC_BUILD__ === 'string' ? __CC_BUILD__ : 'dev'

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '5175' },
    token: { type: 'string' },
    db: { type: 'string' },
    'watch-parent': { type: 'boolean' },
    'without-user-settings': { type: 'boolean', default: false },
    memory: { type: 'boolean', default: false },
  },
})

if (values['without-user-settings'] && launch.startedBy !== null) {
  console.error('[agent-host] --without-user-settings is for a host a script starts, not the desktop app, the keeper or serve')
  process.exit(1)
}

if (values.db === '') refuse('[agent-host] --db names no file: give the store a path, or start with --memory')

const control = launch.underKeeper || launch.startedBy === 'app' ? new ControlChannel(process.stdin) : null

const token = values.token || handedToken || randomBytes(16).toString('hex')
const httpSecret = randomBytes(32).toString('base64url')

start.at('data folder')
let movedNote: string | null = null
function openDataDir(db: string | undefined): { dbPath: string; privateRoot: string } {
  const { dir, legacy, besideDb } = chooseDataDir(process.env, homedir(), db)
  const privateRoot = besideDb ? chooseDataDir(process.env, homedir()).dir : dir
  movedNote = legacy && migrateLegacyDataDir(legacy, dir) ? `[agent-host] data folder moved: ${legacy} -> ${dir}` : null
  mkdirSync(dir, { recursive: true })
  process.env.CC_DATA_DIR = dir
  return { dbPath: db ?? join(dir, 'store.db'), privateRoot }
}
function openMemoryDataDir(): void {
  if (process.env.CC_DATA_DIR) return
  const dir = mkdtempSync(join(tmpdir(), 'centralu-memory-'))
  process.env.CC_DATA_DIR = dir
  process.once('exit', () => {
    try {
      realOs().files.rmSync(dir, { recursive: true, force: true })
    } catch (e) {
      console.error(`[agent-host] the in-memory data folder ${dir} was left: ${errorMessage(e)}`)
    }
  })
  console.error(`[agent-host] in memory, the data folder is ${dir} until the host exits`)
}
const inMemory = values.memory || values.db === ':memory:'
if (inMemory) openMemoryDataDir()
const opened = inMemory ? null : openDataDir(values.db)
const dbPath = opened?.dbPath ?? ':memory:'
terminalModule.markOwnChildren(dbPath)
const privateFolder = opened ? privateDataFolderFor(opened.dbPath, opened.privateRoot) : null
const madePrivate = privateFolder ? keepDataFolderPrivate(privateFolder) : []

start.at('log')
const stopLog = dbPath === ':memory:' ? () => {} : teeStderrToFile(hostLogPath(dirname(dbPath)))
if (dbPath !== ':memory:') console.error(startupBanner({ build: BUILD, db: dbPath, pid: process.pid }))
if (movedNote) console.error(movedNote)
if (madePrivate.length > 0) console.error(`[agent-host] data folder made private: ${madePrivate.join(', ')}`)

start.at('path')
let leaving = () => false
const toolPath = ensureToolPath(launch.shellPath)
const pathKnown = toolPath.then((found) => {
  if (found.source !== 'unchanged') {
    console.error(`[agent-host] PATH augmented (${found.source === 'shell' ? 'login shell' : 'default candidates'}) ${Math.round(performance.now())} ms after the start`)
  }
  return leaving() ? new Promise<never>(() => {}) : undefined
})

start.at('lock')
let lock: ReturnType<typeof acquireInstanceLock>
try {
  lock = acquireInstanceLock(dbPath, undefined, {
    ...(launch.startedBy ? { by: launch.startedBy } : {}),
    ...(launch.serveFrom ? { from: launch.serveFrom } : {}),
  })
} catch (err) {
  refuse(`[agent-host] ${(err as Error).message}`)
  throw err
}
if (!lock.ok) {
  refuse(lockConflictMessage(lock.holder ?? lock.heldByPid, lock.lockPath, launch.refusedServe))
  process.exit(1)
}
const ownership = lock
process.on('exit', ownership.release)
const systemEnd = dbPath === ':memory:' ? null : takeSystemEnd(dirname(dbPath))
if (systemEnd) console.error(`[agent-host] the last host was told the system was ending, at ${new Date(systemEnd.at).toISOString()}`)
const systemEnding = new SystemEndNotice({
  write: dbPath === ':memory:' ? () => {} : writeSystemEnd(dirname(dbPath)),
  outlived: () => console.error('[agent-host] still running well after the system said it was ending: it did not end'),
})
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
if (dbPath !== ':memory:') clearStoppedMark(dirname(dbPath))
const updateResume = dbPath === ':memory:' ? undefined : updateResumeFolder(dirname(dbPath))

start.at('hold signals')
const signals = holdSignals(process, (line) => console.error(line))

start.at('store')
let store: Store
try {
  store = new Store(dbPath, undefined, ownership.sayWork)
} catch (err) {
  if (!(err instanceof StoreTooNewError)) throw err
  refuse(err.message)
  process.exit(1)
}
start.at('adapters')
const adapters = createAdapters({ ...terminalModule.personOpener(), claudeUserSettings: !values['without-user-settings'], git: runGit })

const folderMove = await moveAssistantFolders(assistantFolderMove(store, adapters.values()), { dryRun: realOs().env.get('CC_FOLDER_MOVE') === 'dry-run' }).catch(
  (e: unknown): MoveOutcome => {
    console.error(`[folder-move] stopped: ${errorMessage(e)}`)
    return { kind: 'blocked', reasons: [errorMessage(e)], notices: [stoppedNotice(errorMessage(e))] }
  },
)
if (folderMove.kind === 'planned') {
  for (const line of [...folderMove.lines, ...folderMove.blocked.map((b) => `blocked: ${b}`)]) console.error(`[folder-move] dry run: ${line}`)
}

start.at('work job')
const workJobSaid = workJobLine(await workJob)
if (workJobSaid) console.error(workJobSaid)

start.at('services')
const screens = new Gate<Parameters<HostServer['pushTerminal']>[0]>()
const events = new Gate<NormalizedEvent>()
let port: number | undefined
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
    ...(systemEnd ? { systemEnd } : {}),
  },
  env: process.env,
  dataRoot: dataRoot(),
  themesFolder: join(dataRoot(), 'themes'),
  drain: hostDrain,
}
const host = assemble(assembleDeps)
const { mgr, apps, hostMailbox, terminals, commandRuns, hostUpdates, themes, reports, activity } = host
const { updates, agentVersions } = hostUpdates
const { sleeper } = mgr
await themes.start().catch((e: Error) => console.error(`[themes] the themes folder is unavailable: ${e.message}`))
if (process.env.CC_SLEEP_AFTER_MS) console.error(`[agent-host] idle sessions sleep after ${sleeper.afterMs() ?? 'never'} ms (CC_SLEEP_AFTER_MS)`)
let stopNow: (() => void) | null = null
let stopAsked = false
let stoppingForUpdate = false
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
if (control && (launch.startedBy === 'app' || launch.underKeeper)) {
  control.on('stop', (m) => {
    const forUpdate = m.forUpdate === true
    if (launch.underKeeper && !forUpdate && dbPath !== ':memory:') markQuit(dirname(dbPath))
    stopFromRequest({ forUpdate }, launch.underKeeper ? 'the keeper' : 'the window')
  })
}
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

start.at('links')
const { links, server, elevation } = link(host, assembleDeps, {
  selfName: () => hostname().replace(/\.local$/i, '') || 'a linked computer',
  stopHost: launch.startedByServe && !launch.underKeeper ? (o) => stopFromRequest(o) : undefined,
  systemEnding: systemEndingTold,
  pathKnown,
})
screens.open((f) => server.pushTerminal(f))
events.open((e) => {
  server.broadcast(e)
  apps.resources.heard(e)
})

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
      stops: { settled: stopsSettled },
      git: { stopAll: () => stopGitChildren() },
      links,
      apps: apps.externalApps,
      sessions: mgr.tenure,
      signIns: host.signIns,
      appChanges: apps.appChanges,
      themes,
      reports,
      inlineViews: apps.inlineViews,
      views: apps.views,
      server,
      store,
    }),
  log: (line) => console.error(line),
  stopLog,
  exit: (code) => process.exit(code),
  pid: process.pid,
  beforeLeave: () => askSystem(),
})
leaving = () => shutdown.leaving

start.at('listen')
await raceTimeout(elevation, 3_000, undefined)
try {
  port = await server.listen()
} catch (err) {
  console.error(`\n[agent-host] failed to start\n${(err as Error).message}\n`)
  process.exit(1)
}

start.at('ready')
hostStdout.line(JSON.stringify({ ready: true, port, token, db: dbPath }))
warmProcessTable()
if (launch.underKeeper) hostStdout.line(JSON.stringify({ swap: { stopsForUpdate: true } }))
void pathKnown.then(() => {
  if (!shutdown.leaving) startPrograms()
})
if (launch.startedBy === 'keeper' || launch.startedBy === 'app') {
  void pathKnown
    .then(() => toolPath)
    .then(({ shell }) => nodeOfTheShell(shell, realOs()))
    .then((node) => node !== undefined && hostStdout.line(JSON.stringify({ node })))
    .catch((e: unknown) => console.error(`[agent-host] the login shell's Node could not be looked at: ${errorMessage(e)}`))
}

function startPrograms(): void {
  hostUpdates.restartEnded(mgr.tenure.takeUpdateEnded(), {
    projectFolders: new Set(store.projects.listProjects().map((p) => mgr.projects.registry.cwdOf(p.id))),
    terminals,
    runs: commandRuns,
    log: (line) => console.error(line),
  }, realOs())
  mgr.tenure.startPrograms()
  setTimeout(() => {
    apps.adoption.run().catch((e: Error) => console.error(`[mini apps] moving user-folder mini apps into projects failed: ${e.message}`))
  }, 0)
  setTimeout(() => {
    hostMailbox.afterReady()
    if (folderMove.kind === 'moved') withdrawFolderMoveNotices(store.mailbox, () => hostMailbox.mailbox.announce())
    if (folderMove.kind === 'moved' || folderMove.kind === 'blocked') {
      for (const n of folderMove.notices) hostMailbox.mailbox.notice(PERSON, { body: n.body, facts: n.untilMoved ? { folderMove: true } : {}, dedupeKey: n.key })
    }
  }, 0)
  updates.start()
  if (hostUpdates.copyFollowsHost({ entry: process.argv[1], hubInstall: join(dataRoot(), 'remote'), swapMayPrompt: copySwapMayPrompt() })) {
    void updates.followHost()
  }
  links.start()
  void mgr.worktree.removeUnstarted()
  void mgr.worktree.sweepLeftovers()
  void mgr.tenure.tidy()
  mgr.apps.lateTexts.goOnAfterRestart()
  agentVersions.start()
  sleeper.start()
  mgr.context.start()
}

if (launch.underKeeper) {
  stopActivity = hostUpdates.activityReport(activity, hostStdout.line)
}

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

console.error(start.done())
