import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseDocument } from 'yaml'

const WORKFLOW = '.github/workflows/release.yml'
const lines = readFileSync(new URL(`../${WORKFLOW}`, import.meta.url), 'utf8').split('\n')
type Step = { name?: string; uses?: string; run?: string; shell?: string; with?: Record<string, unknown> }
type Job = { steps: Step[]; permissions?: Record<string, string>; strategy?: { 'fail-fast'?: boolean; matrix?: { exclude?: unknown } } }
const parsed = parseDocument(lines.join('\n')).toJS() as { concurrency: { 'cancel-in-progress': boolean }; permissions: Record<string, string>; jobs: Record<string, Job> }

function job(name: string): string[] {
  const start = lines.indexOf(`  ${name}:`)
  expect(start, `${WORKFLOW} has no job named "${name}"`).toBeGreaterThan(-1)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^ {2}\S/.test(l))
  return (end === -1 ? rest : rest.slice(0, end)).filter((l) => !l.trim().startsWith('#'))
}

const shimPins = Object.keys(
  (
    JSON.parse(readFileSync(new URL('../packaging/npm/centralu/package.json', import.meta.url), 'utf8')) as {
      optionalDependencies?: Record<string, string>
    }
  ).optionalDependencies ?? {},
)

describe('the release workflow publishes exactly what the shim pins', () => {
  it('the platform matrix and the shim optionalDependencies name the same platforms', () => {
    const matrix = job('platform')
      .map((l) => /^\s*- target: (\S+)$/.exec(l)?.[1])
      .filter((t): t is string => t !== undefined)

    expect(matrix.length, 'no live matrix entries found — did the matrix change shape?').toBeGreaterThan(0)
    const published = matrix.map(
      (t) =>
        (
          JSON.parse(readFileSync(new URL(`../packaging/npm/${t}/package.json`, import.meta.url), 'utf8')) as {
            name: string
          }
        ).name,
    )
    expect(published.sort()).toEqual(shimPins.sort())
  })

  it('builds every host-only package in a platform job, which the shim waits for', () => {
    const matrix = job('platform')
      .map((l) => /^\s*- target: (\S+)$/.exec(l)?.[1])
      .filter((t): t is string => t !== undefined)
    const pin = JSON.parse(readFileSync(new URL('../packaging/remote-runtime.json', import.meta.url), 'utf8')) as { node: { archives: Record<string, unknown> } }
    for (const platform of Object.keys(pin.node.archives)) expect(matrix, platform).toContain(platform)
  })

  it('release-npm.mts publishes a host-only package first and asks the registry before every publish', () => {
    const script = readFileSync(new URL('../scripts/release-npm.mts', import.meta.url), 'utf8')
    expect(script).toMatch(/for \(const pkgDir of \[\.\.\.\(HOST_PKG \? \[HOST_PKG\] : \[\]\), \.\.\.\(ARCH_PKG \? \[ARCH_PKG\] : \[\]\), \.\.\.\(platformOnly \? \[\] : \[MAIN_PKG\]\)\]\)/)
    const loop = script.slice(script.indexOf('for (const pkgDir of [...(HOST_PKG'))
    expect(loop.indexOf('publishStep(')).toBeGreaterThan(-1)
    expect(loop.indexOf('publishStep(')).toBeLessThan(loop.indexOf("'publish', '--access'"))
    expect(script).toContain('hostPackageProblems(HOST_PKG, target.id)')
    expect(script).toContain('await stillMissing(')
  })

  it('the shim job waits for every platform job', () => {
    const needs = job('shim').find((l) => l.trim().startsWith('needs:'))
    expect(needs, 'the shim job must declare needs').toBeDefined()
    expect(needs).toContain('platform')
    expect(needs).toContain('guard')
  })

  it('the version guard runs before anything is built', () => {
    expect(job('platform').find((l) => l.trim().startsWith('needs:'))).toContain('guard')
  })
})

describe('a publish that has begun is never cut short, nor started by mistake', () => {
  const publishStep = (job: string) => parsed.jobs[job]!.steps.find((s) => (s.run ?? '').includes('pnpm release:npm $args'))!

  it('never cancels a release in flight, nor one platform for another that failed: a package on the registry cannot be taken back', () => {
    expect(parsed.concurrency['cancel-in-progress']).toBe(false)
    expect(parsed.jobs.platform!.strategy!['fail-fast']).toBe(false)
  })

  it("gives the workflow's token read access alone: the npm credential lives in the npm-publish environment", () => {
    expect(parsed.permissions).toEqual({ contents: 'read' })
    for (const [name, job] of Object.entries(parsed.jobs)) expect(Object.values(job.permissions ?? {}), name).not.toContain('write')
  })

  it('adds --publish in the shell only when DRY_RUN is exactly "false", never through an expression whose && || falls through on an empty string', () => {
    for (const job of ['platform', 'shim']) expect(publishStep(job).run, job).toContain('if [ "$DRY_RUN" = "false" ]; then args="$args --publish"; fi\n')
    expect(lines.join('\n')).not.toMatch(/\$\{\{[^}]*--publish/)
  })

  it('runs the publish in bash on every runner, Windows included, whose PowerShell would read set -euo pipefail as an error', () => {
    expect(publishStep('platform').shell).toBe('bash')
  })

  it('points npm at the registry through setup-node, whose .npmrc lies outside the checkout: one inside would be a credential in the workspace and a dirty tree release-npm.mts refuses', () => {
    for (const job of ['platform', 'shim']) {
      const node = parsed.jobs[job]!.steps.find((s) => s.uses?.startsWith('actions/setup-node@'))!
      expect(node.with?.['registry-url'], job).toBe('https://registry.npmjs.org')
    }
    expect(Object.values(parsed.jobs).flatMap((j) => j.steps.map((s) => s.run ?? '')).join('\n')).not.toContain('.npmrc')
  })
})

describe('the environment gate stays conditional', () => {
  for (const name of ['platform', 'shim']) {
    it(`${name} publishes behind npm-publish, and rehearses without it`, () => {
      const environment = job(name).find((l) => l.trim().startsWith('environment:'))
      expect(environment, `the ${name} job must be gated`).toBeDefined()
      expect(environment).toContain('npm-publish')
      expect(environment, 'the gate must depend on dry_run, not apply unconditionally').toContain('dry_run')
    })
  }
})

describe('the content signing key stays behind the gate', () => {
  const platform = job('platform')
  const keyLines = lines.filter((l) => !l.trim().startsWith('#') && l.includes('CONTENT_SIGNING_KEY'))

  it('appears once, in the platform job, only for the target that writes a manifest', () => {
    expect(keyLines).toHaveLength(1)
    expect(platform).toContain(keyLines[0])
    expect(keyLines[0]).toContain('secrets.CONTENT_SIGNING_KEY')
    expect(keyLines[0], 'only the darwin job should hold the key').toContain("matrix.target == 'darwin-arm64'")
    expect(lines.join('\n')).not.toContain('CONTENT_SIGNING_KEY_NEXT')
  })

  it('a publish requires a real key and a rehearsal does not', () => {
    const require = platform.find((l) => l.includes('--require-content-key'))
    expect(require, 'the publish path must ask for --require-content-key').toBeDefined()
    expect(require).toContain('"$DRY_RUN" = "false"')
    expect(require).toContain('darwin-arm64')
  })

  it('the manifest upload cannot fail a job that has already published', () => {
    const at = platform.findIndex((l) => l.includes('name: Keep the content manifest'))
    expect(at).toBeGreaterThan(-1)
    expect(platform.slice(at, at + 4).some((l) => l.trim() === 'continue-on-error: true')).toBe(true)
  })
})

describe('a tagged run skips verify only after a rehearsal on the same tree', () => {
  const TREE = 't'.repeat(40)
  const runOf = (extra: Record<string, unknown>) => ({ id: 70, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', head_sha: 'a'.repeat(40), html_url: 'https://github.com/ijun17/centralu/actions/runs/70', ...extra })
  const github = (runs: Record<string, unknown>[], trees: Record<string, string> = {}) => {
    const asked: string[] = []
    const api = async (path: string) => {
      asked.push(path)
      if (path.includes('/actions/workflows/release.yml/runs?')) return { workflow_runs: runs }
      const sha = /\/git\/commits\/([0-9a-f]+)$/.exec(path)?.[1]
      if (sha) return { tree: { sha: trees[sha] ?? TREE } }
      throw new Error(`unexpected ${path}`)
    }
    return { api, asked }
  }
  const decide = async (event: string, gh: { api: (p: string) => Promise<unknown> }) =>
    (await import('../scripts/release-rehearsal.mjs')).decide({ event, repo: 'ijun17/centralu', tree: TREE, api: gh.api })

  it('skips it on a tag push after a successful rehearsal on the same tree, and says which', async () => {
    const gh = github([runOf({ id: 71, head_sha: 'b'.repeat(40) }), runOf({})], { ['b'.repeat(40)]: 'x'.repeat(40) })
    const d = await decide('push', gh)
    expect(d.skip).toBe(true)
    expect(d.why).toContain('Rehearsal run 70')
    expect(gh.asked[0]).toBe('repos/ijun17/centralu/actions/workflows/release.yml/runs?event=workflow_dispatch&status=success&per_page=100')
  })

  it('runs it for a rehearsal, another tree, a run that did not succeed, a tag run, or when GitHub does not answer', async () => {
    const dispatch = github([runOf({})])
    expect((await decide('workflow_dispatch', dispatch)).skip).toBe(false)
    expect(dispatch.asked).toEqual([])
    expect((await decide('push', github([runOf({})], { ['a'.repeat(40)]: 'x'.repeat(40) }))).skip).toBe(false)
    expect((await decide('push', github([runOf({ conclusion: 'failure' }), runOf({ status: 'in_progress', conclusion: null })]))).skip).toBe(false)
    expect((await decide('push', github([runOf({ event: 'push' })]))).skip).toBe(false)
    const down = await decide('push', { api: async () => Promise.reject(new Error('HTTP 502')) })
    expect(down).toMatchObject({ skip: false, why: expect.stringContaining('HTTP 502') })
  })

  it('asks in guard, with read access to the runs, and skips the verify jobs only on "true"', () => {
    const guard = job('guard').join('\n')
    expect(guard).toMatch(/permissions:\n {6}contents: read\n {6}actions: read/)
    expect(guard).toContain('skip_verify: ${{ steps.rehearsal.outputs.skip_verify }}')
    expect(guard).toMatch(/id: rehearsal\n {8}env:\n {10}GITHUB_TOKEN: \$\{\{ github\.token \}\}\n {8}run: node scripts\/release-rehearsal\.mjs/)
    expect(job('verify').join('\n')).toContain("if: needs.guard.outputs.skip_verify != 'true'")
    const script = readFileSync(new URL('../scripts/release-npm.mts', import.meta.url), 'utf8')
    expect(script).toContain("const skipVerify = process.argv.includes('--skip-verify')")
    expect(script).toMatch(/verifyThenStamp\(\{\n {2}scripts: target\?\.verify \?\? \['verify'\],\n {2}skipVerify,\n/)
  })

  it('verifies on each runner a package is built on, and the shim\'s, before anything is published', () => {
    const rows = (name: string) => {
      const pairs: [string, string][] = []
      const body = job(name)
      for (const [i, l] of body.entries()) {
        const target = /^\s*- target: (\S+)$/.exec(l)?.[1]
        const runner = /^\s*runner: (\S+)$/.exec(body[i + 1] ?? '')?.[1]
        if (target && runner) pairs.push([target, runner])
      }
      return pairs
    }
    const shimRunner = /^ {4}runs-on: (\S+)$/m.exec(job('shim').join('\n'))?.[1]
    expect(rows('verify').sort()).toEqual([...rows('platform'), ['shim', shimRunner!] as [string, string]].sort())
    const verify = job('verify').join('\n')
    expect(verify).toContain('target: [linux-x64, darwin-arm64, linux-arm64, win32-x64, shim]')
    expect(verify).toContain('part: [checks, 1, 2, 3]')
    expect(verify).toContain('run: pnpm exec tsx tooling/os-tests.ts --linux --shard ${{ matrix.part }}/${{ matrix.shards }} --out "$RUNNER_TEMP/verify-tests.txt"')
    const shardsOf = (target: string) => Number(new RegExp(`- target: ${target}\\n\\s+runner: \\S+\\n\\s+shards: (\\d+)`).exec(verify)?.[1])
    expect(['linux-x64', 'darwin-arm64', 'linux-arm64', 'shim'].map(shardsOf)).toEqual([3, 3, 3, 3])
    expect(parsed.jobs.verify!.strategy!.matrix!.exclude).toEqual([1, 2, 3].map((part) => ({ target: 'win32-x64', part })))
    expect(verify).toContain('run: pnpm exec vitest run --maxWorkers=3')
    expect(verify).toContain('run: pnpm lint && pnpm depcruise && pnpm typecheck')
    expect(verify).not.toContain('CENTRALU_VERSION')
    const win32 = /verify: \[([^\]]*)\]/.exec(readFileSync(new URL('../scripts/release-npm.mts', import.meta.url), 'utf8'))?.[1] ?? ''
    expect(win32.split(',').map((s) => `pnpm ${s.trim().replace(/'/g, '')}`).join(' && ')).toBe('pnpm lint && pnpm depcruise && pnpm typecheck')
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts.verify).toBe('pnpm lint && pnpm depcruise && pnpm typecheck && pnpm test')
    expect(verify).toContain('run: pnpm exec vitest run tooling/styles.test.ts')
    const passed = "(needs.verify.result == 'success' || (needs.verify.result == 'skipped' && needs.guard.outputs.skip_verify == 'true'))"
    for (const name of ['platform', 'shim']) {
      const body = job(name).join('\n')
      expect(body, name).toMatch(/needs: \[guard, (verify, platform|verify)\]/)
      expect(body, name).toContain(passed)
      expect(body, name).toContain('args="$args --skip-verify"')
    }
    expect(job('shim').join('\n')).toContain("needs.platform.result == 'success'")
  })
})
