import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { USER_APP_SCOPE, appKeyOf, type MiniappInfo } from '@cc/protocol'
import type { MiniappCalls } from './miniapp-calls.js'
import { miniappOf, type MiniappEntry } from './miniapp-entry.js'
import type { MiniappLifecycle } from './miniapp-lifecycle.js'
import type { SpawnSpec } from '../process/miniapp-process.js'
import { serveBroker } from '../broker/broker.js'
import type { BrokerDesk } from '../broker/desk.js'
import type { MiniappRef } from '../rules/ref.js'
import type { RuntimeDeps, RuntimeTiming } from './runtime-types.js'
import { redactor, type Redact, type SecretStore } from '../process/secrets.js'
import { MiniappUnavailableError } from '../rules/unavailable.js'

export class MiniappStartEnv {
  constructor(
    private readonly deps: Pick<RuntimeDeps, 'dataRoot' | 'env' | 'resources'>,
    private readonly timing: RuntimeTiming,
    private readonly secrets: SecretStore,
    private readonly calls: Pick<MiniappCalls, 'openRuns'>,
    private readonly desk: Pick<BrokerDesk, 'refused' | 'handle' | 'notice' | 'answers' | 'archive' | 'hostData'>,
    private readonly lifecycle: Pick<MiniappLifecycle, 'setBusy'>,
  ) {}

  spawnSpec(e: MiniappEntry, pipeId: number): SpawnSpec {
    const m = e.manifest!
    const scopeDir = this.scopeDir(e.ref)
    const dataDir = this.dataDirOf(e.ref)
    mkdirSync(dataDir, { recursive: true })
    const appKey = this.appKey(e.ref)
    const secrets = this.secrets.forApp(appKey, m.secrets ?? [])
    const env: NodeJS.ProcessEnv = { MallocSpaceEfficient: '1' }
    for (const [k, v] of Object.entries(this.deps.env ?? process.env)) {
      if (k.startsWith('CC_') || k.startsWith('CENTRALU_')) continue
      env[k] = v
    }
    Object.assign(env, secrets, {
      CENTRALU_MINIAPP_ID: e.ref.appId,
      CENTRALU_MINIAPP_DATA: dataDir,
      CENTRALU_APP_ID: e.ref.appId,
      CENTRALU_APP_DATA: dataDir,
    })
    return {
      command: m.server.command,
      args: m.server.args,
      cwd: e.dir,
      env,
      logPath: join(this.deps.dataRoot, 'app-logs', scopeDir, `${e.ref.appId}.log`),
      logMaxBytes: this.timing.logMaxBytes,
      redact: this.masker(e.ref),
      prior: e.life.verdict,
      probeTimeoutMs: this.timing.probeTimeoutMs,
      connectTimeoutMs: this.timing.connectTimeoutMs,
      exitWaitMs: this.timing.startExitWaitMs,
      serveFd3: (fd3, note) =>
        serveBroker(
          fd3,
          {
            openRun: (runId) => {
              const run = this.calls.openRuns.get(runId)
              return run && run.entry === e && run.pipeId === pipeId ? run.abort.signal : null
            },
            note,
            busy: (reason) => this.lifecycle.setBusy(e, pipeId, reason),
            notify: (to, text) => this.desk.notice({ ref: e.ref, name: m.name, manifest: m }, to, text),
            answers: (mailId) => this.desk.answers(e.ref, mailId),
            archive: (sessionId) => this.desk.archive({ ref: e.ref, name: m.name, manifest: m }, sessionId),
            hostData: (args, parentRunId) => this.desk.hostData({ ref: e.ref, name: m.name, manifest: m }, args, parentRunId),
            refused: (tool, args, why) => this.desk.refused({ ref: e.ref, name: m.name, manifest: m }, tool, args, why),
          },
          (tool, args, call) => this.desk.handle({ ref: e.ref, name: m.name, manifest: m }, tool, args, call),
          { keepaliveMs: this.timing.brokerKeepaliveMs, resources: this.deps.resources?.open(miniappOf(e)) },
        ),
    }
  }

  dataDirOf(ref: MiniappRef): string {
    return join(this.deps.dataRoot, 'app-data', this.scopeDir(ref), ref.appId)
  }

  private pathSafe(ref: MiniappRef): MiniappRef {
    if (ref.projectId !== null && !/^[A-Za-z0-9-]+$/.test(ref.projectId)) throw new MiniappUnavailableError(`This project id cannot be used in a path: ${ref.projectId}`)
    return ref
  }

  private scopeDir(ref: MiniappRef): string {
    return this.pathSafe(ref).projectId ?? USER_APP_SCOPE
  }

  masker(ref: MiniappRef): Redact {
    return redactor(this.secrets.all(this.appKey(ref)))
  }

  appKey(ref: MiniappRef): string {
    return appKeyOf(this.pathSafe(ref))
  }

  secretSlots(e: MiniappEntry): Pick<MiniappInfo, 'secrets' | 'secretsUnreadable'> {
    const declared = e.manifest?.secrets ?? []
    if (declared.length === 0) return {}
    const stored = this.secrets.names(this.appKey(e.ref))
    const trouble = this.secrets.trouble(this.appKey(e.ref))
    return { secrets: declared.map((name) => ({ name, set: stored.has(name) })), ...(trouble ? { secretsUnreadable: trouble } : {}) }
  }
}
