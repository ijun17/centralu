import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseDocument } from 'yaml'

const WORKFLOW = '.github/workflows/release.yml'
const lines = readFileSync(new URL(`../${WORKFLOW}`, import.meta.url), 'utf8').split('\n')
type Step = { name?: string; id?: string; env?: Record<string, string>; uses?: string; run?: string; shell?: string; with?: Record<string, unknown> }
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
    for (const name of ['build', 'platform']) expect(job(name).find((l) => l.trim().startsWith('needs:')), name).toContain('guard')
  })
})

describe('a publish that has begun is never cut short, nor started by mistake', () => {
  const publishStep = (job: string) => parsed.jobs[job]!.steps.find((s) => (s.run ?? '').includes('pnpm release:npm $args'))!

  it('never cancels a release in flight, nor one platform for another that failed: a package on the registry cannot be taken back', () => {
    expect(parsed.concurrency['cancel-in-progress']).toBe(false)
    for (const name of ['build', 'platform']) expect(parsed.jobs[name]!.strategy!['fail-fast'], name).toBe(false)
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

describe('verify runs in the rehearsal, and a tag publishes only what one passed', () => {
  it('gives guard read access to the runs, and leaves verify out of a tag run alone', () => {
    const guard = job('guard').join('\n')
    expect(guard).toMatch(/permissions:\n {6}contents: read\n {6}actions: read\n {6}checks: read/)
    expect(guard).toMatch(/GITHUB_TOKEN: \$\{\{ github\.token \}\}\n {8}run: node scripts\/release-guard\.mjs/)
    expect(job('verify').join('\n')).toContain("if: needs.guard.outputs.dry_run != 'false'")
    const script = readFileSync(new URL('../scripts/release-npm.mts', import.meta.url), 'utf8')
    expect(script).toContain("const skipVerify = process.argv.includes('--skip-verify')")
    expect(script).toMatch(/verifyThenStamp\(\{\n {2}scripts: target\?\.verify \?\? \['verify'\],\n {2}skipVerify,\n/)
  })

  it('builds beside verify in a rehearsal, not at all for a tag, and lets no failed part pass for a success, since the guard trusts how the whole rehearsal ended', () => {
    const build = parsed.jobs.build as Job & { needs: unknown; if?: string }
    expect(build.needs).toBe('guard')
    expect(build.if).toBe("needs.guard.outputs.dry_run != 'false'")
    const optional = Object.entries(parsed.jobs).flatMap(([name, job]) => [job, ...job.steps].filter((x) => (x as Record<string, unknown>)['continue-on-error'] !== undefined).map((x) => `${name}: ${(x as Step).name}`))
    expect(optional).toEqual(['platform: Keep the content manifest'])
  })

  it('packs in a rehearsal only what that rehearsal built, and publishes without a build only for a tag', () => {
    const platform = parsed.jobs.platform as Job & { needs: unknown; if?: string }
    expect(platform.needs).toEqual(['guard', 'build'])
    expect(platform.if).toBe("${{ !cancelled() && needs.guard.result == 'success' && (needs.build.result == 'success' || (needs.build.result == 'skipped' && needs.guard.outputs.dry_run == 'false')) }}")
  })

  it('verifies on each runner a package is built on, and the shim\'s, before a rehearsal succeeds', () => {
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
    expect(verify).toContain('run: pnpm exec tsx tooling/os-tests.ts --linux --out "$RUNNER_TEMP/verify-tests.txt"')
    const shardsOf = (target: string) => Number(new RegExp(`- target: ${target}\\n\\s+runner: \\S+\\n\\s+shards: (\\d+)`).exec(verify)?.[1])
    expect(['linux-x64', 'darwin-arm64', 'linux-arm64', 'shim'].map(shardsOf)).toEqual([3, 3, 3, 3])
    expect(parsed.jobs.verify!.strategy!.matrix!.exclude).toEqual([1, 2, 3].map((part) => ({ target: 'win32-x64', part })))
    expect(verify).toContain('run: pnpm exec vitest run --shard=${{ matrix.part }}/${{ matrix.shards }} --maxWorkers=3')
    expect(verify).toContain('run: pnpm lint && pnpm depcruise && pnpm typecheck')
    expect(verify).not.toContain('CENTRALU_VERSION')
    const win32 = /verify: \[([^\]]*)\]/.exec(readFileSync(new URL('../scripts/release-npm.mts', import.meta.url), 'utf8'))?.[1] ?? ''
    expect(win32.split(',').map((s) => `pnpm ${s.trim().replace(/'/g, '')}`).join(' && ')).toBe('pnpm lint && pnpm depcruise && pnpm typecheck')
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts.verify).toBe('pnpm lint && pnpm depcruise && pnpm typecheck && pnpm test')
    expect(verify).toContain('run: pnpm exec vitest run tooling/styles.test.ts')
    for (const name of ['platform', 'shim']) expect(job(name).join('\n'), name).toContain('args="$args --skip-verify"')
    expect(job('shim').join('\n')).toContain('needs: [guard, verify, platform]')
    expect(job('shim').join('\n')).toContain("(needs.verify.result == 'success' || (needs.verify.result == 'skipped' && needs.guard.outputs.dry_run == 'false'))")
    expect(job('shim').join('\n')).toContain("needs.platform.result == 'success'")
  })
})

describe('what a tag publishes is the build its rehearsal kept', () => {
  const { build, platform } = parsed.jobs as Record<'build' | 'platform', Job>
  const text = (name: string) => job(name).join('\n')

  it('builds on the runner that later packs and publishes it', () => {
    expect((build.strategy!.matrix as { include: unknown }).include).toEqual((platform.strategy!.matrix as { include: unknown }).include)
  })

  it('compiles the app in a job that holds no secret and no environment', () => {
    expect(text('build')).not.toMatch(/secrets\b|environment:|registry-url/)
    expect(text('platform')).not.toMatch(/APPIMAGE_EXTRACT_AND_RUN|tauri-tools|apt-packages|--skip-build/)
  })

  it('names the artifact and its digest in a notice of the build job, under the name the publish looks for', async () => {
    const { buildJob } = await import('../scripts/release-github.mjs')
    const upload = build.steps.find((s) => s.id === 'upload')!
    expect((build as Job & { name: string }).name).toBe(buildJob('${{ matrix.target }}'))
    expect(upload.with).toMatchObject({ name: 'build-${{ matrix.target }}-${{ github.run_attempt }}', 'if-no-files-found': 'error' })
    const notice = build.steps.at(-1)!
    expect(notice.env).toEqual({ ARTIFACT: '${{ steps.upload.outputs.artifact-id }}', SHA256: '${{ steps.build.outputs.sha256 }}' })
    expect(notice.run).toBe('echo "::notice::kept build: artifact $ARTIFACT, sha256 $SHA256"')
  })

  it('takes the build by its id and the digest of that notice, from the rehearsal of a tag or from this run', () => {
    const at = (match: (s: Step) => boolean) => platform.steps.findIndex(match)
    const find = at((s) => s.id === 'kept')
    const download = at((s) => s.uses?.startsWith('actions/download-artifact@') ?? false)
    const publish = at((s) => (s.run ?? '').includes('pnpm release:npm $args'))
    expect(find).toBeGreaterThan(-1)
    expect(download).toBeGreaterThan(find)
    expect(publish).toBeGreaterThan(download)
    const run = '${{ needs.guard.outputs.rehearsal || github.run_id }}'
    expect(platform.steps[find]!.env!.RUN).toBe(run)
    expect(platform.steps[download]!.with).toMatchObject({ 'artifact-ids': '${{ steps.kept.outputs.artifact }}', 'run-id': run })
    expect(platform.steps[publish]!.env!.KEPT_SHA256).toBe('${{ steps.kept.outputs.sha256 }}')
    expect(platform.steps[publish]!.run).toContain('args="--platform-only --kept-build=$KEPT_SHA256"\n')
    expect(platform.permissions).toEqual({ contents: 'read', actions: 'read', checks: 'read' })
  })

  it('a rehearsal starts the packed Windows window as a first start, after it was packed', () => {
    const at = (text: string) => platform.steps.findIndex((s) => (s.run ?? '').includes(text))
    const start = at('node scripts/first-start.mjs packaging/npm/win32-x64/Centralu/centralu.exe')
    expect(start).toBeGreaterThan(at('pnpm release:npm $args'))
    expect((platform.steps[start] as { if?: string }).if).toBe("matrix.target == 'win32-x64' && needs.guard.outputs.dry_run != 'false'")
  })

  it('the first start waits for words the sidebar of a connected window still says', () => {
    const words = /getByTestId\('sidebar'\)\.getByText\('([^']+)'\)/.exec(readFileSync(new URL('../scripts/first-start.mjs', import.meta.url), 'utf8'))![1]!
    expect(readFileSync(new URL('../packages/ui/src/features/sidebar/NoProjects.tsx', import.meta.url), 'utf8')).toContain(words)
  })

  it('compiles nothing when it was given a kept build, and lets nothing catch a refused one', () => {
    const script = readFileSync(new URL('../scripts/release-npm.mts', import.meta.url), 'utf8')
    expect(script).toMatch(/\n {2}if \(keptBuild !== undefined\) \{\n {4}step\([^\n]+\n {4}takeBuild\(ROOT, target\.output, keptBuild, origin\)\n {4}console\.log\([^\n]+\n {2}\} else if \(skipBuild\) \{\n[^\n]+\n {2}\} else \{\n {4}step\('Building the release app'\)/)
    expect(script.match(/^ +'tauri',$/gm)).toHaveLength(1)
    expect(script).toContain("process.argv.find((a) => a.startsWith('--kept-build='))?.slice('--kept-build='.length)")
  })
})
