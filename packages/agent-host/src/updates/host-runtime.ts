import { APP_VERSION, type NormalizedEvent, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import type { Store } from '../dev-services/store.js'
import { updateAtRest as updateAtRestOf, type ActivitySnapshot } from '../idle.js'
import type { ToolQueries } from '../sessions/port.js'
import { AgentVersionService, type AgentVersionDeps } from './agent-versions.js'
import { hostBuild, startActivityReport } from './keeper-link.js'
import { UpdateApplyBroker } from './update-apply.js'
import { restartEnded, type Ended } from './update-ended.js'
import { recordUpdateEnded, type UpdateResumeFolder } from './update-resume.js'
import { copyFollowsHost, installsByDefault, updateSwitches, type InstallFacts } from './update-switches.js'
import { hostUpdateService, hubUpdatesMachines } from './updates.js'
import type { UpdatesAsked } from './updates-asked.js'

/** What the host's updates are made with */
export type UpdatesHostDeps = {
  store: Store
  adapters: ReadonlyMap<ToolName, AgentAdapter>
  /** Where what the updates say to the screens goes */
  push: (e: NormalizedEvent) => void
  env: Record<string, string | undefined>
  /** This build's commit (`dev` from source), who started this host, and the keeper's word of where its build came from */
  build: string
  startedBy: 'app' | 'keeper' | 'serve' | null
  keeperSource: string | undefined
  installedCopy: string
  family: InstallFacts['family']
  /** The windows connected now, which an agent's "Apply now" asks */
  windows: () => number
  sessions: {
    table: AgentVersionDeps['sessions']
    processes: AgentVersionDeps['processes']
    sessionSettings: AgentVersionDeps['notes']
    toolQueries: Pick<ToolQueries, 'forgetModels'>
    /** Every session event: a session that just said something is not quiet yet */
    hear(listener: (e: NormalizedEvent) => void): void
  }
  /** An agent's update_centralu, which checks, installs and applies through what is made here */
  asked: Pick<UpdatesAsked, 'updates' | 'updateApply' | 'updateAtRest'>
  /** What is running right now, for the one idle rule (`hostBusy`, idle.ts) */
  activity: () => ActivitySnapshot
  /** Whether the host drains to stop: no update starts by itself then */
  drain: { readonly draining: boolean }
}

/** The host's updates: its own, the agent CLIs', an agent's "Apply now", and what a stop for an update leaves the next host */
export type UpdatesHost = ReturnType<typeof updatesHost>

/**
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
export function updatesHost(deps: UpdatesHostDeps) {
  const { store, push, build } = deps
  const thisBuild = hostBuild(build, deps.keeperSource)
  // Both on for a person who never chose (2026-10-20); installing only in the person's desktop app: update-switches.ts
  const installByDefault = installsByDefault({
    build,
    startedBy: deps.startedBy,
    bundlePath: thisBuild.bundlePath ?? null,
    installedCopy: deps.installedCopy,
    env: deps.env,
    family: deps.family,
  })
  const { auto, autoApply } = updateSwitches(store.settings, { installByDefault })
  const updates = hostUpdateService((status) => push({ type: 'update_status', status }), deps.env, {
    // A host from source never installs by itself, whatever is stored (`installsByItself`)
    build,
    // On by default when nothing has been saved yet. Since the check is read-only and every failure
    // is swallowed, leaving it on costs nothing, while leaving it off traps **someone who never once
    // opens settings** on an old version forever — that person is exactly the one most likely to stay
    // stale.
    readAuto: () => auto.read(),
    writeAuto: (on) => auto.write(on),
    readAutoApply: () => autoApply.read(),
    writeAutoApply: (on) => autoApply.write(on),
  })
  deps.asked.updates.set(updates)
  /*
   * An agent's "Apply now" (#665): the windows are asked over the event stream and answer by RPC (update-apply.ts). The
   * server is made after this; it is only read once a call runs, after listen.
   */
  const apply = new UpdateApplyBroker({ push, windows: deps.windows, status: () => updates.current() })
  deps.asked.updateApply.set(apply)
  /**
   * Whether the person's Automatic updates are on and the host is idle (#1509): applying an update then is what the host does by
   * itself, so the cards that guard it (an agent's `update_centralu` apply, a script's `updates.apply`) are not raised. `besides`
   * is the session asking, whose own turn is not counted (`hostBusyBesides`). Never while the host drains to stop
   */
  const updateAtRest = (besides?: string): boolean =>
    updateAtRestOf({ automatic: autoApply.read(), draining: deps.drain.draining, activity: deps.activity(), ...(besides !== undefined ? { besides } : {}) })
  deps.asked.updateAtRest.set(updateAtRest)
  /*
   * The installed agent CLIs, and moving idle sessions onto them (#297). "Move idle sessions to a newly installed agent
   * CLI" is on unless the person turned it off (the owner's decision, 2026-10-05): a restart only happens when nothing in
   * the session would be lost, the conversation continues through resume, and a line in the conversation says so.
   */
  const AUTO_APPLY_AGENT_VERSIONS_KEY = 'agents.autoApplyVersions'
  const autoApplyAgentVersions = store.settings.flag(AUTO_APPLY_AGENT_VERSIONS_KEY, true)
  const agentVersions = new AgentVersionService({
    tools: () => [...deps.adapters.values()].map((a) => ({ tool: a.tool, installedVersion: a.installedVersion?.bind(a) })),
    sessions: deps.sessions.table,
    processes: deps.sessions.processes,
    notes: deps.sessions.sessionSettings,
    // Not listening yet: the first window asks
    publish: (status) => push({ type: 'agent_versions', status }),
    versionChanged: (tool) => deps.sessions.toolQueries.forgetModels(tool),
    readAutoApply: () => autoApplyAgentVersions.read(),
    writeAutoApply: (on) => autoApplyAgentVersions.write(on),
  })
  deps.sessions.hear((e) => agentVersions.observe(e))
  // A tool's own install and sign-in (#59) tell every window as they go: no RPC is waiting when a download ends
  for (const a of deps.adapters.values()) {
    a.setup?.onChange((setup) => push({ type: 'tool_setup', tool: a.tool, setup }))
    void a.setup?.checkUpdate?.()
  }
  return {
    updates,
    apply,
    agentVersions,
    /** Which build this is and where it came from, in every hello_ok (#280, keeper-link.ts) */
    build: thisBuild,
    updateAtRest,
    /** Automatic updates cover the linked machines too (#1508): one on an older release follows this hub's version; none starts while this host drains to stop */
    machinesFollow: () => hubUpdatesMachines({ build, current: APP_VERSION, autoApply: autoApply.read(), draining: deps.drain.draining }),
    /** The terminals and Run commands a linked hub's update ended come back (#1902), before any screen asks for them */
    restartEnded,
    /** What an update's stop ends besides the turns, written down for the host that starts next (#1618) */
    recordEnded: (folder: UpdateResumeFolder, ended: Ended) => recordUpdateEnded(folder, ended),
    /** A host a linked hub installed brings this machine's desktop copy to its own version (#1736): the hub's update has none */
    copyFollowsHost: (o: { entry: string | undefined; hubInstall: string; swapMayPrompt: boolean }) =>
      copyFollowsHost({ build, startedBy: deps.startedBy, env: deps.env, family: deps.family, ...o }),
    /** The activity report the keeper's idle rule reads (#280, keeper-link.ts) */
    activityReport: (snapshot: () => ActivitySnapshot, write: (line: string) => void) => startActivityReport(snapshot, write),
  }
}
