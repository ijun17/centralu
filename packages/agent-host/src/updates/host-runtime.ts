import { APP_VERSION, type NormalizedEvent, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import type { ToolSignIns } from '../tool-sign-ins.js'
import type { Store } from '../dev-services/store.js'
import type { RunPastHost } from '../os/port.js'
import { realOs } from '../os/real.js'
import { updateAtRest as updateAtRestOf, type ActivitySnapshot } from '../idle.js'
import { AgentVersionService, type AgentVersionDeps } from './agent-versions.js'
import { cliUpdate } from './cli-hand-over.js'
import { cliUpdates } from './cli-update-run.js'
import { hostBuild, startActivityReport } from './keeper-link.js'
import { UpdateApplyBroker } from './update-apply.js'
import { restartEnded, type Ended } from './update-ended.js'
import { recordUpdateEnded, type UpdateResumeFolder } from './update-resume.js'
import { copyFollowsHost, installsByDefault, updatesAgentClis, updateSwitches, type InstallFacts } from './update-switches.js'
import { hostUpdateService, hubUpdatesMachines } from './updates.js'
import type { UpdatesAsked, UpdatesAskedTexts } from './updates-asked.js'

export type UpdatesHostDeps = {
  store: Store
  adapters: ReadonlyMap<ToolName, AgentAdapter>
  push: (e: NormalizedEvent) => void
  env: Record<string, string | undefined>
  build: string
  startedBy: 'app' | 'keeper' | 'serve' | null
  keeperSource: string | undefined
  installedCopy: string
  dataRoot: string
  runPastHost: RunPastHost
  tellAssistant: (text: string, dedupeKey: string) => void
  texts: Pick<UpdatesAskedTexts, 'cliNotUpdated'>
  family: InstallFacts['family']
  windows: () => number
  sessions: {
    signIns: Pick<ToolSignIns, 'changed'>
    table: AgentVersionDeps['sessions']
    processes: AgentVersionDeps['processes']
    sessionSettings: AgentVersionDeps['notes']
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
  const cli = updatesAgentClis({ build, version: APP_VERSION, env: deps.env }) ? cliUpdates({ folder: realOs().paths.path.join(deps.dataRoot, 'cli-updates'), start: deps.runPastHost }) : null
  const agentVersions = new AgentVersionService({
    tools: () =>
      [...deps.adapters.values()].map((a) => ({
        tool: a.tool,
        installedVersion: a.installedVersion?.bind(a),
        ...(cli
          ? cliUpdate(a, {
              run: cli.run(a.tool),
              output: cli.output(a.tool),
              tell: (n) => deps.tellAssistant(deps.texts.cliNotUpdated(n), `cli-update:${a.tool}:${n.installed ?? 'none'}`),
            })
          : {}),
      })),
    ...(cli ? { updateEnded: (tool: ToolName) => cli.ended(tool) } : {}),
    sessions: deps.sessions.table,
    processes: deps.sessions.processes,
    notes: deps.sessions.sessionSettings,
    publish: (status) => push({ type: 'agent_versions', status }),
    readAutoApply: () => autoApplyAgentVersions.read(),
    writeAutoApply: (on) => autoApplyAgentVersions.write(on),
  })
  deps.sessions.hear((e) => agentVersions.observe(e))
  for (const a of deps.adapters.values()) {
    a.setup?.onChange((setup) => deps.sessions.signIns.changed(a.tool, setup))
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
