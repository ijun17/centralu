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

export type UpdatesHostDeps = {
  store: Store
  adapters: ReadonlyMap<ToolName, AgentAdapter>
  push: (e: NormalizedEvent) => void
  env: Record<string, string | undefined>
  build: string
  startedBy: 'app' | 'keeper' | 'serve' | null
  keeperSource: string | undefined
  installedCopy: string
  family: InstallFacts['family']
  windows: () => number
  sessions: {
    table: AgentVersionDeps['sessions']
    processes: AgentVersionDeps['processes']
    sessionSettings: AgentVersionDeps['notes']
    toolQueries: Pick<ToolQueries, 'forgetModels'>
    hear(listener: (e: NormalizedEvent) => void): void
  }
  asked: Pick<UpdatesAsked, 'updates' | 'updateApply' | 'updateAtRest'>
  activity: () => ActivitySnapshot
  drain: { readonly draining: boolean }
}

export function updatesHost(deps: UpdatesHostDeps) {
  const { store, push, build } = deps
  const thisBuild = hostBuild(build, deps.keeperSource)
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
    build,
    readAuto: () => auto.read(),
    writeAuto: (on) => auto.write(on),
    readAutoApply: () => autoApply.read(),
    writeAutoApply: (on) => autoApply.write(on),
  })
  deps.asked.updates.set(updates)
  const apply = new UpdateApplyBroker({ push, windows: deps.windows, status: () => updates.current() })
  deps.asked.updateApply.set(apply)
  const updateAtRest = (besides?: string): boolean =>
    updateAtRestOf({ automatic: autoApply.read(), draining: deps.drain.draining, activity: deps.activity(), ...(besides !== undefined ? { besides } : {}) })
  deps.asked.updateAtRest.set(updateAtRest)
  const AUTO_APPLY_AGENT_VERSIONS_KEY = 'agents.autoApplyVersions'
  const autoApplyAgentVersions = store.settings.flag(AUTO_APPLY_AGENT_VERSIONS_KEY, true)
  const agentVersions = new AgentVersionService({
    tools: () => [...deps.adapters.values()].map((a) => ({ tool: a.tool, installedVersion: a.installedVersion?.bind(a) })),
    sessions: deps.sessions.table,
    processes: deps.sessions.processes,
    notes: deps.sessions.sessionSettings,
    publish: (status) => push({ type: 'agent_versions', status }),
    versionChanged: (tool) => deps.sessions.toolQueries.forgetModels(tool),
    readAutoApply: () => autoApplyAgentVersions.read(),
    writeAutoApply: (on) => autoApplyAgentVersions.write(on),
  })
  deps.sessions.hear((e) => agentVersions.observe(e))
  for (const a of deps.adapters.values()) {
    a.setup?.onChange((setup) => push({ type: 'tool_setup', tool: a.tool, setup }))
    void a.setup?.checkUpdate?.()
  }
  return {
    updates,
    apply,
    agentVersions,
    build: thisBuild,
    updateAtRest,
    machinesFollow: () => hubUpdatesMachines({ build, current: APP_VERSION, autoApply: autoApply.read(), draining: deps.drain.draining }),
    restartEnded,
    recordEnded: (folder: UpdateResumeFolder, ended: Ended) => recordUpdateEnded(folder, ended),
    copyFollowsHost: (o: { entry: string | undefined; hubInstall: string; swapMayPrompt: boolean }) =>
      copyFollowsHost({ build, startedBy: deps.startedBy, env: deps.env, family: deps.family, ...o }),
    activityReport: (snapshot: () => ActivitySnapshot, write: (line: string) => void) => startActivityReport(snapshot, write),
  }
}
