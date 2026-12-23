import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AdapterCapabilities, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../../adapters/contract.js'
import { storeRunLedger } from '../miniapp-run-ledger.js'
import { Miniapps, type RuntimeTiming } from '../runtime/runtime.js'
import { Store } from '../../dev-services/store.js'
import { removeTree } from '../../temp-dir.test-helpers.js'

export type PlantKit = {
  plantMiniapp(parentDir: string, id: string, over?: Record<string, unknown>): string
  PROJECT_MINIAPPS: readonly string[]
}

export const FIXTURE_MINIAPP = fileURLToPath(new URL('../runtime/test-fixtures/app.mjs', import.meta.url))

export function plantAttachMiniapp(kit: PlantKit, projectPath: string, id: string, logs: string, o: { root?: boolean } = {}): { open(): void } {
  const gate = join(logs, `${id}.gate`)
  const server = { command: process.execPath, args: [FIXTURE_MINIAPP, '--log', join(logs, `${id}.jsonl`), '--gate', gate, '--mode', 'attach'] }
  if (o.root) kit.plantMiniapp(dirname(projectPath), basename(projectPath), { id, server })
  else kit.plantMiniapp(join(projectPath, ...kit.PROJECT_MINIAPPS), id, { server })
  return { open: () => writeFileSync(gate, '') }
}

type Rec = { t: string; pid: number; runId?: string | null; method?: string }

export type AttachWorld = {
  root: string
  dataRoot: string
  roots: { p1: string; p2: string }
  trust: { p1: boolean; p2: boolean }
  store: Store
  rt: Miniapps
  plant(where: 'p1' | 'p2' | 'itself', id: string, args?: string[]): string
  plantRoot(where: 'p1' | 'p2', id: string, args?: string[]): string
  records(id: string): Rec[]
  gate(id: string): string
  dispose(): Promise<void>
}

export function attachWorld(kit: PlantKit, timing: Partial<RuntimeTiming> = {}): AttachWorld {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-apps-attach-')))
  const dataRoot = join(root, 'data')
  const roots = { p1: join(root, 'p1'), p2: join(root, 'p2') }
  const logs = join(root, 'fixture-logs')
  for (const d of [dataRoot, roots.p1, roots.p2, logs]) mkdirSync(d)
  const trust = { p1: true, p2: false }
  const store = new Store()
  const ownProjects: { id: string; path: string; trusted: boolean }[] = []
  const rt = new Miniapps({
    projects: () => [
      { id: 'p1', path: roots.p1, trusted: trust.p1 },
      { id: 'p2', path: roots.p2, trusted: trust.p2 },
      ...ownProjects,
    ],
    dataRoot,
    reservedIds: ['control'],
    watchFlushMs: 40,
    timing: { idleMs: 60_000, graceMs: 500, probeTimeoutMs: 3_000, connectTimeoutMs: 10_000, ...timing },
    runs: storeRunLedger(store),
  })
  rt.refresh()
  const world: AttachWorld = {
    root,
    dataRoot,
    roots,
    trust,
    store,
    rt,
    plant(where, id, args = ['--mode', 'attach']) {
      const parent = where === 'itself' ? join(root, 'own') : join(roots[where], ...kit.PROJECT_MINIAPPS)
      if (where === 'itself') ownProjects.push({ id, path: join(parent, id), trusted: true })
      return kit.plantMiniapp(parent, id, {
        server: { command: process.execPath, args: [FIXTURE_MINIAPP, '--log', join(logs, `${id}.jsonl`), '--gate', world.gate(id), ...args] },
      })
    },
    plantRoot(where, id, args = ['--mode', 'attach']) {
      return kit.plantMiniapp(root, where, {
        id,
        server: { command: process.execPath, args: [FIXTURE_MINIAPP, '--log', join(logs, `${id}-${where}.jsonl`), '--gate', world.gate(id), ...args] },
      })
    },
    records(id) {
      const f = join(logs, `${id}.jsonl`)
      if (!existsSync(f)) return []
      return readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Rec)
    },
    gate: (id) => join(logs, `${id}.gate`),
    async dispose() {
      await rt.dispose()
      store.close()
      await removeTree(root)
    },
  }
  return world
}

class Handle implements SessionHandle {
  externalId = 'ext-1'
  constructor(readonly sessionId: string) {}
  send(_text: string) {}
  respondApproval() {
    return false
  }
  interrupt() {}
  async dispose() {}
}

export class CapturingAdapter implements AgentAdapter {
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: false,
  }
  seen: CreateSessionOpts[] = []
  constructor(readonly tool: ToolName = 'claude') {}
  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  protected handle(opts: CreateSessionOpts, _emit: EventSink): SessionHandle {
    return new Handle(opts.sessionId)
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    this.seen.push(opts)
    return this.handle(opts, emit)
  }
  last(): CreateSessionOpts {
    return this.seen.at(-1)!
  }
}
