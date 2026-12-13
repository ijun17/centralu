import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import type { ShippedAdapter, SurfaceEnv } from '../packages/agent-host/src/adapters/contract.js'
import { createAdapters } from '../packages/agent-host/src/adapters/registry.js'
import { runGit } from '../packages/agent-host/src/dev-services/git-exec.js'
import { execTool } from '../packages/agent-host/src/tool-run.js'
import { baselineSource, compareSurface, findingsKey, surfaceReport, type SurfaceFinding } from '../packages/agent-host/src/adapters/surface-drift.js'

const ADAPTERS = fileURLToPath(new URL('../packages/agent-host/src/adapters/', import.meta.url))

export type Gh = (args: readonly string[], input?: string) => Promise<string>

export type DriftDeps = {
  adapters: ReadonlyMap<string, Pick<ShippedAdapter, 'surface'>>
  env: SurfaceEnv
  record?: boolean
  fileIssue?: boolean
  skip?: ReadonlyMap<string, string>
  gh?: Gh
  write?: (path: string, text: string) => void
  today?: string
  log?: (line: string) => void
}

const marker = (tool: string) => `<!-- surface-drift:${tool}`
const keyOf = (findings: readonly SurfaceFinding[]) => createHash('sha256').update(findingsKey(findings)).digest('hex').slice(0, 16)

async function fileIssue(gh: Gh, tool: string, body: string, key: string, version: string, log: (l: string) => void): Promise<void> {
  const text = `${body}\n\n${marker(tool)} key:${key} -->\n`
  const open = JSON.parse(await gh(['issue', 'list', '--state', 'open', '--limit', '200', '--json', 'number,body'])) as { number: number; body: string }[]
  const mine = open.find((i) => i.body.includes(marker(tool)))
  if (!mine) {
    const url = (await gh(['issue', 'create', '--title', `Surface drift: ${tool} offers what its adapter has not reviewed`, '--body-file', '-'], text)).trim()
    log(`[surface] ${tool}: filed ${url}`)
    return
  }
  if (mine.body.includes(`key:${key}`)) {
    log(`[surface] ${tool}: #${mine.number} already says this`)
    return
  }
  await gh(['issue', 'edit', String(mine.number), '--body-file', '-'], text)
  await gh(['issue', 'comment', String(mine.number), '--body-file', '-'], `The weekly run read ${version}, and what it finds changed: the description now says what it found.`)
  log(`[surface] ${tool}: updated #${mine.number}`)
}

export async function runSurfaceDrift(deps: DriftDeps): Promise<number> {
  const log = deps.log ?? ((l: string) => console.log(l))
  const today = deps.today ?? new Date().toISOString().slice(0, 10)
  let failed = 0
  for (const [tool, adapter] of deps.adapters) {
    const skipped = deps.skip?.get(tool)
    if (skipped !== undefined) {
      log(`[surface] ${tool}: not read: ${skipped}`)
      continue
    }
    const surface = adapter.surface
    try {
      const reading = surface.read(await surface.gather(deps.env))
      if (deps.record) {
        const path = join(ADAPTERS, tool, 'surface-baseline.ts')
        ;(deps.write ?? ((p, t) => writeFileSync(p, t)))(path, baselineSource(reading, today))
        log(`[surface] ${tool}: recorded ${reading.version} as the baseline`)
        continue
      }
      const findings = compareSurface(reading, surface.limitations, surface.baseline)
      if (findings.length === 0) {
        log(`[surface] ${tool}: nothing new since ${surface.baseline.version} (read ${reading.version})`)
        continue
      }
      const report = surfaceReport(tool, reading, surface.baseline, findings)
      log(`[surface] ${tool}: ${findings.length} finding(s)\n\n${report}\n`)
      if (deps.fileIssue) await fileIssue(deps.gh ?? gh, tool, report, keyOf(findings), reading.version, log)
    } catch (e) {
      log(`[surface] ${tool}: ${e instanceof Error ? e.message : String(e)}`)
      failed++
    }
  }
  return failed > 0 ? 1 : 0
}

const RUN_LIMIT_MS = 300_000

const run = async (command: string, args: readonly string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<string> => {
  const { stdout } = await execTool(command, args, {
    timeoutMs: opts.timeoutMs ?? RUN_LIMIT_MS,
    maxBuffer: 64 * 1024 * 1024,
    ...(opts.input !== undefined ? { input: opts.input } : {}),
  })
  return stdout
}
const gh: Gh = (args, input) => run('gh', args, input !== undefined ? { input } : {})

export function latestEnv({ timeoutMs = RUN_LIMIT_MS }: { timeoutMs?: number } = {}): { env: SurfaceEnv; dispose(): void } {
  const temps: string[] = []
  const tempDir = () => {
    const d = mkdtempSync(join(tmpdir(), 'surface-drift-'))
    temps.push(d)
    return d
  }
  const installed = new Map<string, Promise<string>>()
  const env: SurfaceEnv = {
    packageDir(name) {
      let dir = installed.get(name)
      if (!dir) {
        const prefix = tempDir()
        dir = run('npm', ['install', '--prefix', prefix, '--no-audit', '--no-fund', '--loglevel=error', `${name}@latest`], { timeoutMs }).then(() => join(prefix, 'node_modules', name))
        installed.set(name, dir)
      }
      return dir
    },
    run: (command, args) => run(command, args, { timeoutMs }),
    tempDir,
  }
  return { env, dispose: () => temps.forEach((d) => rmSync(d, { recursive: true, force: true })) }
}

export function skippedTools(argv: readonly string[]): Map<string, string> {
  const skipped = new Map<string, string>()
  argv.forEach((arg, i) => {
    if (arg !== '--skip') return
    const [tool = '', ...reason] = (argv[i + 1] ?? '').split(':')
    if (tool) skipped.set(tool, reason.join(':').trim() || 'skipped')
  })
  return skipped
}

if (isMain(import.meta.url)) {
  const { env, dispose } = latestEnv()
  try {
    process.exitCode = await runSurfaceDrift({
      adapters: createAdapters({ git: runGit }),
      env,
      record: process.argv.includes('--record'),
      fileIssue: process.argv.includes('--file-issue'),
      skip: skippedTools(process.argv),
    })
  } finally {
    dispose()
  }
}
