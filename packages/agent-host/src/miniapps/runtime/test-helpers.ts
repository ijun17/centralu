import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { MANIFEST_FILE, MANIFEST_VERSION } from '../rules/manifest.js'
import type { AgentTokens, MiniappRunListed, MiniappRunRow, RunLedger } from '../rules/runs.js'
import type { BrokerHost } from '../broker/desk.js'
import type { MiniappResources, ResourceDoor } from '../resources/port.js'
import { eventually } from '../../../../../tooling/test-timing.js'

export const PROJECT_MINIAPPS = ['.centralu', 'miniapps'] as const
export const OLD_PROJECT_MINIAPPS = ['.centralu', 'apps'] as const

export function plantMiniapp(
  parentDir: string,
  id: string,
  over: Record<string, unknown> = {},
  raw?: string,
): string {
  const dir = join(parentDir, id)
  mkdirSync(dir, { recursive: true })
  const manifest = {
    manifestVersion: MANIFEST_VERSION,
    id,
    name: `App ${id}`,
    version: '0.1.0',
    description: `test mini app ${id}`,
    server: { command: process.execPath, args: ['server.mjs'] },
    ...over,
  }
  writeFileSync(join(dir, MANIFEST_FILE), raw ?? JSON.stringify(manifest, null, 2))
  return dir
}

export const IMPORTS_FILE = 'app-imports.json'

export function plantImportedMiniapp(dataRoot: string, id: string, over: Record<string, unknown> = {}): string {
  const dir = plantMiniapp(join(dataRoot, 'apps'), id, over)
  writeImportMark(dataRoot, id, dir)
  return dir
}

export function writeImportMark(dataRoot: string, id: string, dir: string, at = Date.now(), source = dir): void {
  const file = join(dataRoot, IMPORTS_FILE)
  const marks = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {}
  marks[id] = { source, importedAt: at, inoExact: statSync(dir, { bigint: true }).ino.toString(), confirmed: null }
  writeFileSync(file, JSON.stringify(marks, null, 2), { mode: 0o600 })
}

export const PROCESS_WAIT_MS = 10_000

export async function until<T>(read: () => T, ok: (v: T) => boolean, ms = PROCESS_WAIT_MS): Promise<T> {
  const got = await eventually(() => {
    const v = read()
    if (!ok(v)) throw new Error(`the last value was ${inspect(v, { depth: 3 })}`)
    return { v }
  }, ms)
  return got.v
}

export function sentRuns(rt: object, appId?: string): string[] {
  const { openRuns } = (rt as { calls: { openRuns: Map<string, { pipeId: number | null; entry: { ref: { appId: string } } }> } }).calls
  return [...openRuns].filter(([, r]) => r.pipeId !== null && (appId === undefined || r.entry.ref.appId === appId)).map(([id]) => id)
}

export function memoryLedger(): RunLedger & { rows: MiniappRunRow[]; failures: { runId: string; args: string; result: string | null }[] } {
  const rows: MiniappRunRow[] = []
  const failures: { runId: string; args: string; result: string | null }[] = []
  const tokens = new Map<string, AgentTokens>()
  return {
    rows,
    failures,
    begin: (r) => void rows.push({ ...r }),
    end: (id, { tokens: t, ...e }) => {
      const r = rows.find((x) => x.id === id)
      if (r) Object.assign(r, e)
      if (t) tokens.set(id, t)
    },
    link: (id, sessionId) => {
      const r = rows.find((x) => x.id === id)
      if (r) r.sessionId = sessionId
    },
    keepFailure: (f) => void failures.push({ runId: f.runId, args: f.args, result: f.result }),
    list: (projectId, appId, limit): MiniappRunListed[] =>
      rows
        .filter((r) => r.appId === appId && r.projectId === projectId)
        .reverse()
        .slice(0, limit)
        .map((r) => ({ ...r, tokens: tokens.get(r.id) ?? null, failure: null })),
    agentUse: (projectId, appId, since) => {
      const ran = rows.filter((r) => r.appId === appId && r.projectId === projectId && r.kind === 'broker' && r.tool === 'run_agent' && r.sessionId && r.createdAt >= since)
      const counted = ran.map((r) => tokens.get(r.id)).filter((t) => !!t)
      return {
        runs: ran.length,
        durationMs: ran.reduce((n, r) => n + (r.durationMs ?? 0), 0),
        tokens: counted.length ? { input: counted.reduce((n, t) => n + t.input, 0), output: counted.reduce((n, t) => n + t.output, 0) } : null,
      }
    },
    prune: () => 0,
    settleUnfinished: () => 0,
  }
}

export function fakeBrokerHost(over: Partial<BrokerHost> = {}): BrokerHost {
  const never = (what: string) => () => Promise.reject(new Error(`${what} is not part of this test`))
  return {
    defaultAgentTool: () => 'claude',
    agentLabel: (tool) => (tool === 'claude' ? 'Claude Code' : tool),
    startAgent: never('startAgent'),
    ...over,
  }
}

export function fakeResources(over: Partial<ResourceDoor> = {}): Pick<MiniappResources, 'open'> {
  const door: ResourceDoor = { projects: () => [], sessions: () => ({ sessions: [] }), transcript: () => null, git: async () => null, listen: () => () => {}, ...over }
  return { open: () => door }
}
