import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { MiniappInfo, NormalizedEvent } from '@cc/protocol'
import { runtimeViewSource } from '../../packages/agent-host/src/miniapps/views/miniapp-view-source.js'
import {
  Miniapps,
  resultText,
  type MiniappCallOutcome,
  type MiniappRef,
  type MiniappRunRow,
  type RunLedger,
} from '../../packages/agent-host/src/miniapps/runtime/runtime.js'
import { MANIFEST_FILE } from '../../packages/agent-host/src/miniapps/rules/manifest.js'
import { InlineViews } from '../../packages/agent-host/src/miniapps/views/inline-views.js'
import type { SessionMiniappAttachment } from '../../packages/agent-host/src/miniapps/reach/miniapp-attachment.js'
import { SessionMiniappsHub } from '../../packages/agent-host/src/miniapps/reach/session-miniapps.js'
import { APP_CALL_TEXTS, RUN_STATUS_SPEC } from '../../packages/agent-host/src/tools/app-call-texts.js'
import type { ViewHost } from '../../packages/agent-host/src/miniapps/views/view-host.js'
import { startViewServer } from './view-server.js'
import { removeTree } from '../../tooling/remove-tree.js'

export type PublicApp = {
  id: string
  pkg: string
  version: string
  integrity: string
  name: string
}

export const PUBLIC_APPS = {
  time: {
    id: 'basic-vanillajs',
    pkg: '@modelcontextprotocol/server-basic-vanillajs',
    version: '2.0.1',
    integrity:
      'sha512-ada8pelZQ0hUVXX/hECamIb46vucGDHOQEi8LE12EjnonFX5BvUYpCavcKZhP/0RwU7DRVthC9ZUrEj7+L38vQ==',
    name: 'Get Time (ext-apps example)',
  },
  monitor: {
    id: 'system-monitor',
    pkg: '@modelcontextprotocol/server-system-monitor',
    version: '2.0.1',
    integrity:
      'sha512-+VdtFJ5EddntRd5+e05TVhgRFMPlbTjVMVK0lsQ3lBNHHicBQuwh3BK1JMJ0wVqmpJSocmLUWiAMAhZQr6Jy/w==',
    name: 'System Monitor (ext-apps example)',
  },
} as const satisfies Record<string, PublicApp>

const CACHE_DIR = fileURLToPath(
  new URL('../../node_modules/.cache/centralu-e2e-public-apps/', import.meta.url),
)

async function fetchPackage(app: PublicApp): Promise<string> {
  const dir = join(CACHE_DIR, `${app.pkg.replace('/', '+')}@${app.version}`)
  const pkgDir = join(dir, 'package')
  if (existsSync(join(pkgDir, 'dist', 'index.js'))) return pkgDir

  const url = `https://registry.npmjs.org/${app.pkg}/-/${app.pkg.split('/')[1]}-${app.version}.tgz`
  let tgz: Buffer
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    tgz = Buffer.from(await res.arrayBuffer())
  } catch (e) {
    throw new Error(
      `Could not fetch ${app.pkg}@${app.version} (${(e as Error).message}). The compatibility e2e needs the ` +
        `network once to fetch it into ${CACHE_DIR}`,
    )
  }
  const got = `sha512-${createHash('sha512').update(tgz).digest('base64')}`
  if (got !== app.integrity)
    throw new Error(`${app.pkg}@${app.version}: tarball hash ${got} is not the pinned ${app.integrity}`)

  mkdirSync(CACHE_DIR, { recursive: true })
  const staging = `${dir}.${process.pid}.${randomUUID()}`
  mkdirSync(staging)
  try {
    writeFileSync(join(staging, 'package.tgz'), tgz)
    execFileSync('tar', ['-xzf', 'package.tgz'], { cwd: staging })
    rmSync(join(staging, 'package.tgz'))
    const { version } = JSON.parse(readFileSync(join(staging, 'package', 'package.json'), 'utf8')) as {
      version: string
    }
    if (version !== app.version)
      throw new Error(`${app.pkg}: the tarball says ${version}, pinned ${app.version}`)
    renameSync(staging, dir)
  } catch (e) {
    rmSync(staging, { recursive: true, force: true })
    if (!existsSync(join(pkgDir, 'dist', 'index.js'))) throw e
  }
  return pkgDir
}

function wrapperManifest(app: PublicApp, pkgDir: string): Record<string, unknown> {
  return {
    manifestVersion: 1,
    id: app.id,
    name: app.name,
    version: app.version,
    description: `${app.pkg}@${app.version}, unmodified`,
    server: { command: process.execPath, args: [join(pkgDir, 'dist', 'index.js'), '--stdio'] },
  }
}

export type Run = MiniappRunRow
export type ToolResult = NonNullable<MiniappCallOutcome['result']>

export type PublicAppsHost = {
  views: ViewHost
  runtime: Miniapps
  useProject(projectId: string): void
  list(): MiniappInfo[]
  session(sessionId: string, projectId: string): SessionMiniappAttachment
  callAsView(ref: MiniappRef, tool: string, args: Record<string, unknown>): Promise<ToolResult>
  forwardTo(send: ((e: NormalizedEvent) => Promise<unknown>) | null): void
  runs(ref: MiniappRef): Run[]
  close(): Promise<void>
}

export async function startPublicAppsHost(apps: readonly PublicApp[]): Promise<PublicAppsHost> {
  const tmp = mkdtempSync(join(tmpdir(), 'cc-public-apps-'))
  const projectDir = join(tmp, 'project')
  const dataRoot = join(tmp, 'data')
  for (const app of apps) {
    const pkgDir = await fetchPackage(app)
    const dir = join(projectDir, '.centralu', 'apps', app.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(wrapperManifest(app, pkgDir), null, 2) + '\n')
  }
  mkdirSync(dataRoot, { recursive: true })

  const rows = new Map<string, Run>()
  const ledger: RunLedger = {
    begin: (row) => void rows.set(row.id, { ...row }),
    end: (id, end) => {
      const row = rows.get(id)
      if (row) Object.assign(row, end)
    },
    link: (id, sessionId) => {
      const row = rows.get(id)
      if (row) row.sessionId = sessionId
    },
    keepFailure: () => {},
    list: (projectId, appId, limit) =>
      [...rows.values()]
        .filter((r) => r.projectId === projectId && r.appId === appId)
        .reverse()
        .slice(0, limit)
        .map((r) => ({ ...r, tokens: null, failure: null })),
    agentUse: () => ({ runs: 0, durationMs: 0, tokens: null }),
    prune: () => 0,
    settleUnfinished: () => 0,
  }

  let project: { id: string; path: string; trusted: boolean } | null = null
  const runtime = new Miniapps({
    projects: () => (project ? [project] : []),
    dataRoot,
    reservedIds: ['control'],
    runs: ledger,
  })
  runtime.refresh()

  const server = await startViewServer(runtimeViewSource(runtime))
  const { views } = server
  const hub = new SessionMiniappsHub(runtime, { texts: APP_CALL_TEXTS, runStatus: RUN_STATUS_SPEC })
  let send: ((e: NormalizedEvent) => Promise<unknown>) | null = null
  let queue: Promise<unknown> = Promise.resolve()
  const inline = new InlineViews({
    rt: runtime,
    views,
    calls: hub,
    emit: (e) => {
      const to = send
      if (!to) return
      queue = queue.then(() => to(e)).catch(() => {})
    },
    log: () => {},
  })

  return {
    views,
    runtime,
    useProject(projectId) {
      project = { id: projectId, path: projectDir, trusted: true }
      runtime.refresh()
    },
    list: () => runtime.list(),
    session: (sessionId, projectId) => hub.attach({ id: sessionId, kind: 'worker', projectId }),
    async callAsView(ref, tool, args) {
      const out = await runtime.call(ref, tool, args, { kind: 'view' })
      if (out.result && Array.isArray(out.result.content)) return out.result
      return {
        content: [{ type: 'text', text: out.result ? resultText(out.result) : (out.error ?? '') }],
        isError: true,
      }
    },
    forwardTo(to) {
      send = to
    },
    runs: (ref) => [...rows.values()].filter((r) => r.projectId === ref.projectId && r.appId === ref.appId),
    async close() {
      send = null
      inline.dispose()
      hub.dispose()
      await runtime.dispose()
      await server.close()
      await removeTree(tmp)
    },
  }
}
