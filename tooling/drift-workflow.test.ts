import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDocument } from 'yaml'

const WORKFLOW = '.github/workflows/drift.yml'
const at = (p: string) => new URL(`../${p}`, import.meta.url)
const text = readFileSync(at(WORKFLOW), 'utf8')
const live = text
  .split('\n')
  .filter((l) => !l.trim().startsWith('#'))
  .join('\n')

const scripts = (
  JSON.parse(readFileSync(at('package.json'), 'utf8')) as { scripts: Record<string, string> }
).scripts

const invoked = [...live.matchAll(/\bpnpm ([a-z][a-z0-9:._-]*)/g)]
  .map((m) => m[1])
  .filter((n): n is string => n !== undefined && n !== 'install')

describe('the drift workflow runs checks that exist', () => {
  it('invokes at least one pnpm script per vendor job', () => {
    expect(invoked.length).toBeGreaterThanOrEqual(2)
  })

  it('every pnpm script it invokes is defined in package.json', () => {
    for (const name of invoked) {
      expect(scripts, `${WORKFLOW} runs "pnpm ${name}" but package.json has no such script`).toHaveProperty(name)
    }
  })

  it('the script files those entries point at exist', () => {
    for (const name of invoked) {
      const file = /(\S+\.m?[jt]s)\b/.exec(scripts[name] ?? '')?.[1]
      expect(file, `script "${name}" names no file — did its shape change?`).toBeDefined()
      expect(existsSync(at(file!)), `script "${name}" points at ${file}, which does not exist`).toBe(true)
    }
  })
})

describe('the Codex checks', () => {
  it('run as two jobs, so a name gone and the types gone stale fail apart (#1383 review)', () => {
    expect(live).toMatch(/\n {2}codex-contract:\n[\s\S]*?pnpm codex:bindings --check-contract\n/)
    expect(live).toMatch(/\n {2}codex-types:\n[\s\S]*?pnpm codex:bindings --check-types\n/)
    expect(live).not.toMatch(/codex:bindings --check\n/)
  })
})

describe('the checks target the latest published surfaces, not the pins', () => {
  const drift = readFileSync(at('scripts/claude-sdk-drift.mjs'), 'utf8')

  it('the workflow installs the Codex CLI at @latest', () => {
    expect(live).toContain('@openai/codex@latest')
  })

  it('the claude check installs at @latest', () => {
    expect(drift).toContain("process.argv[2] ?? 'latest'")
  })

  it('the claude check starts npm on every OS, npm being npm.cmd on Windows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc drift '))
    try {
      writeFileSync(join(dir, 'npm.cmd'), '@echo npm was started 1>&2\r\n@exit /b 3\r\n')
      writeFileSync(join(dir, 'npm'), '#!/bin/sh\necho npm was started >&2\nexit 3\n', { mode: 0o755 })
      const env = { PATH: dir, ComSpec: process.env.ComSpec, TMPDIR: dir, TEMP: dir, TMP: dir }
      const r = spawnSync(process.execPath, [fileURLToPath(at('scripts/claude-sdk-drift.mjs'))], { env, encoding: 'utf8' })
      expect(r.stderr).toContain('npm was started')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the claude check watches the package agent-host actually depends on', () => {
    const pkg = /const PKG = '([^']+)'/.exec(drift)?.[1]
    expect(pkg, 'claude-sdk-drift.mjs no longer declares PKG — update this test with its new shape').toBeDefined()
    const deps = (
      JSON.parse(readFileSync(at('packages/agent-host/package.json'), 'utf8')) as {
        dependencies: Record<string, string>
      }
    ).dependencies
    expect(deps, `the drift check watches ${pkg}, which agent-host does not depend on`).toHaveProperty(pkg!)
  })
})

describe('drift is information, not a gate', () => {
  it('triggers on schedule and workflow_dispatch, and on nothing else', () => {
    const on = /^on:\n((?:[ \t]+\S.*\n|\n)*?)(?=^\S)/m.exec(live)?.[1]
    expect(on, `${WORKFLOW} has no on: block`).toBeDefined()
    expect(on).toContain('schedule:')
    expect(on).toContain('workflow_dispatch:')
    const triggers = [...on!.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1])
    expect(triggers.sort()).toEqual(['schedule', 'workflow_dispatch'])
  })
})

describe('a red drift run says that a vendor moved, and nothing else', () => {
  const jobs = (parseDocument(text).toJS() as { jobs: Record<string, { 'timeout-minutes'?: number; steps: { run?: string }[] }> }).jobs

  it('runs every scheduled workflow off the hour, when GitHub delays or drops the most scheduled runs', () => {
    const scheduled = readdirSync(at('.github/workflows/')).flatMap((file) => {
      const on = (parseDocument(readFileSync(at(`.github/workflows/${file}`), 'utf8')).toJS() as { on?: { schedule?: { cron: string }[] } }).on
      return (on?.schedule ?? []).map((s) => [file, s.cron] as const)
    })
    expect(scheduled.map(([file]) => file)).toContain('drift.yml')
    for (const [file, cron] of scheduled) expect(cron.split(' ')[0], file).not.toMatch(/^0+$|\*/)
  })

  it('installs no workspace in the claude-sdk job, whose node_modules hold the pinned SDK this check must not measure', () => {
    expect(jobs['claude-sdk']!.steps.map((s) => s.run ?? '').join('\n')).not.toMatch(/\bpnpm install\b|\bnpm (?:ci|install)\b/)
  })

  it('gives every job a time limit, so a hung registry fails the run rather than holding a runner for six hours', () => {
    for (const [name, job] of Object.entries(jobs)) expect(job['timeout-minutes'], name).toBeGreaterThan(0)
  })
})

describe('the surface job watches what became possible (#270)', () => {
  const job = /^ {2}surface:\n((?: {4,}.*\n|\n)*)/m.exec(live)?.[1] ?? ''
  const script = readFileSync(at('scripts/surface-drift.mts'), 'utf8')

  it('exists, and files its findings as an issue', () => {
    expect(job, `${WORKFLOW} has no surface job`).not.toBe('')
    expect(job).toContain('pnpm drift:surface --file-issue')
    expect(job).toMatch(/GH_TOKEN: \$\{\{ github\.token \}\}/)
  })

  it('may write issues and nothing else', () => {
    expect(job).toMatch(/permissions:\n\s+contents: read\n\s+issues: write\n/)
  })

  it('reads the latest CLIs, not whatever the runner has', () => {
    expect(job).toContain('@anthropic-ai/claude-code@latest')
    expect(job).toContain('@openai/codex@latest')
    expect(job).toContain('@xai-official/grok@latest')
  })

  it("installs each adapter's npm packages at @latest, never the workspace pins", () => {
    expect(script).toContain('`${name}@latest`')
    expect(script).toContain("'--prefix', prefix")
  })

  it('reads every registered adapter, so a new one is watched without editing the job', () => {
    expect(script).toContain('adapters: createAdapters({ git: runGit })')
  })
})
