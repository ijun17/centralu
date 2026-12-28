import type { ToolName } from '@cc/protocol'
import type { AgentAdapter, AgentProcess, AgentSpawnSpec, CreateSessionOpts, EventSink, SessionHandle } from '../contract.js'
import { CLAUDE_RECORDINGS, CLAUDE_REPLAY_SESSION, replayedClaudeAdapter } from '../claude/recorded.test-helpers.js'
import { claudeCodec, withoutAllowedAsks } from '../claude/own-answers.test-helpers.js'
import { CodexAdapter } from '../codex/index.js'
import { CODEX_RECORDINGS, CODEX_REPLAY_SESSION, hasCentraluBridge, RECORDED_BEFORE, recordedSkillsList, wasProjectTrusted } from '../codex/recorded.test-helpers.js'
import { codexCodec, loadRecording, newestVersion, recordedFolders, replaySpawner, type FrameCodec, type Recording, type ReplayPeer } from './replay.test-helpers.js'
import { notingCentraluTools } from './fakes.test-helpers.js'
import { scenariosFor } from './scenarios.test-helpers.js'
import { NO_GIT } from '../codex/no-git.test-helpers.js'

export type ReplayedTool = {
  tool: ToolName
  recordings: string
  adapter(): AgentAdapter
  model: string
  codec(cwd: string, recording: Recording): FrameCodec
  session(opts: CreateSessionOpts, scenario: string, recording: Recording): CreateSessionOpts
}

export const REPLAYED: readonly ReplayedTool[] = [
  {
    tool: 'claude',
    recordings: CLAUDE_RECORDINGS,
    model: CLAUDE_REPLAY_SESSION.model,
    adapter: replayedClaudeAdapter,
    codec: (cwd, recording) => claudeCodec(cwd, recording, scenariosFor('claude').find((s) => s.name === recording.header.scenario)?.session?.() ?? {}, recording.header.host === true),
    session(opts, scenario, recording) {
      const named = scenariosFor('claude').find((s) => s.name === scenario)
      const session: CreateSessionOpts = { ...opts, ...CLAUDE_REPLAY_SESSION, model: named?.model ?? CLAUDE_REPLAY_SESSION.model }
      delete session.centraluTools
      delete session.apps
      return { ...session, ...named?.session?.(), ...(recording.header.host === true ? { centraluTools: notingCentraluTools([]) } : {}) }
    },
  },
  {
    tool: 'codex',
    recordings: CODEX_RECORDINGS,
    model: CODEX_REPLAY_SESSION.model,
    adapter: () => new CodexAdapter({ git: NO_GIT }),
    codec: (cwd, recording) =>
      codexCodec(cwd, {
        skills: recordedSkillsList(),
        since: RECORDED_BEFORE,
        host: !recording.header.host,
        ...(hasCentraluBridge(recording) ? { ignoreParams: ['developerInstructions'], ignoreConfig: [['mcp_servers', 'centralu'], ['projects'], ['model_auto_compact_token_limit']] } : {}),
      }),
    session(opts, scenario, recording) {
      const session: CreateSessionOpts = { ...opts, ...CODEX_REPLAY_SESSION, projectTrusted: wasProjectTrusted(recording), model: scenariosFor('codex').find((s) => s.name === scenario)?.model ?? CODEX_REPLAY_SESSION.model }
      delete session.autoCompactTokens
      if (!hasCentraluBridge(recording)) {
        delete session.centraluTools
        delete session.centraluBridge
        delete session.apps
      }
      return session
    },
  },
]

export const PROBLEM = '[replay] problem'
export const ENDED = '[replay] ended'
export const DRAINED = '[replay] drained'
export const STARTED = '[replay] started'

const OFFLINE = new Set<PropertyKey>(['installedVersion', 'listUsage', 'localUsage', 'account', 'setup'])

export const recordedScenarios = (row: ReplayedTool): string[] => [...new Set(recordedFolders(row.recordings).flatMap((f) => f.names))]

export function recordingFile(row: ReplayedTool, scenario: string): string {
  if (!recordedScenarios(row).includes(scenario)) throw new Error(`no ${row.tool} recording "${scenario}"; the session's folder is named after the scenario it replays (recorded: ${recordedScenarios(row).join(', ')})`)
  return recordedFolders(row.recordings).find((f) => f.dir === newestVersion(row.recordings, scenario))!.file(scenario)
}

export function replayAdapters(tools: readonly ReplayedTool[] = REPLAYED): Map<ToolName, AgentAdapter> {
  const adapters = new Map<ToolName, AgentAdapter>()
  for (const row of tools) {
    const real = row.adapter()
    const replays = new Map<string, { recording: Recording; spawn: (spec: AgentSpawnSpec) => AgentProcess }>()
    const replayOf = (opts: CreateSessionOpts, scenario: string) => {
      const known = replays.get(opts.sessionId)
      if (known) return known
      const recording = withoutAllowedAsks(loadRecording(recordingFile(row, scenario)))
      const { spawn, state } = replaySpawner(recording, row.codec(opts.cwd, recording), (problem) => console.error(`${PROBLEM} ${scenario}: ${problem}`))
      let drained = false
      const started = (spec: AgentSpawnSpec) => {
        const process = spawn(spec) as ReplayPeer
        console.error(`${STARTED} ${scenario}`)
        process.stdout.on('data', () => {
          if (state.left() === 0 && !drained) console.error(`${DRAINED} ${scenario}`)
          drained = state.left() === 0
        })
        process.once('exit', () => console.error(`${ENDED} ${scenario}: own=${process.left()} later=${state.left() - process.left()}`))
        return process
      }
      const made = { recording, spawn: started }
      replays.set(opts.sessionId, made)
      return made
    }
    const opened: { cwd: string; handle: SessionHandle }[] = []
    const createSession = async (opts: CreateSessionOpts, emit: EventSink) => {
      const scenario = opts.cwd.split(/[\\/]/).filter(Boolean).at(-1)!
      const { recording, spawn } = replayOf(opts, scenario)
      const handle = await real.createSession({ ...row.session(opts, scenario, recording), spawn }, emit)
      opened.push({ cwd: opts.cwd, handle })
      return handle
    }
    adapters.set(
      row.tool,
      new Proxy(real, {
        get(target, prop) {
          if (prop === 'createSession') return createSession
          if (prop === 'detect') return async () => ({ tool: row.tool, installed: true, loggedIn: true, detail: 'replay' })
          if (prop === 'listExternalSessions') return async (cwd: string) => opened.filter((o) => o.cwd === cwd && o.handle.externalId).map((o) => ({ externalId: o.handle.externalId!, title: 'replay', updatedAt: Date.now() }))
          if (prop === 'listModels') return async () => [{ id: row.model, label: row.model, efforts: [], defaultEffort: null, tiers: [] }]
          if (OFFLINE.has(prop)) return undefined
          const value: unknown = Reflect.get(target, prop, target)
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
        },
      }),
    )
  }
  return adapters
}
