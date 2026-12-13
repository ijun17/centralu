import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseDocument } from 'yaml'
// @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
import { workflowCheckNames } from '../.centralu/apps/project-board/ci.mjs'
// @ts-expect-error — plain .mjs of a Centralu app (no installs, no types, by the app rules)
import { CRATES_STEP, REPORT_STEP, SHARDS_STEP, classifyRun, jobFailure as failureOf } from '../.centralu/apps/project-board/run-failure.mjs'
// @ts-expect-error — plain .mjs of a Centralu app
import { dispatchInputs, onlyCancelledByBatch } from '../.centralu/apps/project-board/batch.mjs'
import { LINUX_LEFT_OUT, MAC_TESTS, timedTests } from './os-tests.js'
import { REMOTE_NODE_TESTS, balance, remoteNodeTests } from './test-shards.js'
// @ts-expect-error — a plain .mjs script the workflow runs with the runner's own Node
import { CHANGED_MAX, JOB_GROUPS, changedFiles, classify, draftOf, failFastOf, jobGroup, outputs, reaches, screenChanged, screenFiles, tierOf } from '../.github/scripts/ci-changes.mjs'

// Like release-workflow.test.ts, inspect the workflow without adding a YAML dependency.
const workflow = readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
const bundle = workflow.split('  bundle:\n')[1]?.split(/^ {2}\S/m)[0] ?? ''
const steps = bundle.split(/^ {6}- /m).slice(1)

// GitHub refuses a workflow that is not YAML ("Invalid workflow file") and runs no check at all, so a pull request that breaks
// it never gets one (#1980: a step name with ": " in it, which YAML reads as a mapping). Every other test here reads the text.
describe('the workflow is YAML', () => {
  it('parses without an error, and has the jobs', () => {
    for (const file of readdirSync(new URL('../.github/workflows/', import.meta.url)).filter((f) => /[.]ya?ml$/.test(f))) {
      const doc = parseDocument(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8'))
      expect(doc.errors.map((e) => e.message), file).toEqual([])
      expect(Object.keys((doc.toJS() as { jobs: Record<string, unknown> }).jobs).length, file).toBeGreaterThan(0)
    }
  })

  it('refuses a step name with ": " in a plain scalar', () => {
    const step = (name: string) => parseDocument(['steps:', `  - name: ${name}`, ''].join(String.fromCharCode(10)))
    expect(step('pnpm test (host, launcher: the tests)').errors).not.toEqual([])
    expect(step("'pnpm test (host, launcher: the tests)'").errors).toEqual([])
  })
})

describe('the weekly test-times refresh opens no pull request itself (#1983)', () => {
  const refresh = parseDocument(readFileSync(new URL('../.github/workflows/test-durations.yml', import.meta.url), 'utf8')).toJS() as {
    jobs: Record<string, { permissions: Record<string, string>; steps: { name?: string; run?: string }[] }>
  }

  it('pushes the branch and names it in the summary, with no step that creates the pull request and no token to', () => {
    const open = refresh.jobs.open!
    // The repository does not let GITHUB_TOKEN create a pull request, and allowing it would widen the token
    expect(open.permissions).toEqual({ contents: 'write' })
    const lines = open.steps.flatMap((s) => (s.run ?? '').split(/\r?\n/))
    expect(lines.filter((l) => /\bgh pr create\b/.test(l) && !/^\s*echo /.test(l))).toEqual([])
    expect(lines.some((l) => l.includes('GITHUB_STEP_SUMMARY'))).toBe(true)
    expect(lines.some((l) => l.includes('::notice::Pushed'))).toBe(true)
    expect(lines.some((l) => l.includes('echo "gh pr create --base main --head $branch '))).toBe(true)
  })
})

describe('CI bundles carry the release their commit was cut from (#1501)', () => {
  it('fetches the tags and stamps the resolved version before building, on every platform', () => {
    expect(steps[0]).toMatch(/^uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n(?: {10}#[^\n]*\n)* {10}fetch-depth: 0\n {10}filter: blob:none\n/)
    const stamp = steps.findIndex((s) => s.startsWith('name: Stamp the version'))
    const build = steps.findIndex((s) => s.startsWith('name: Build bundle'))
    expect(stamp).toBeGreaterThan(-1)
    expect(stamp).toBeLessThan(build)
    expect(steps[stamp]).not.toContain('if:')
    expect(steps[stamp]).toContain('run: node scripts/stamp-version.mjs "$(node scripts/app-version.mjs --fallback)"\n')
  })
})

describe('CI proves the macOS app bundles without making an unused disk image', () => {
  it('builds only the app on macOS and keeps the default bundles on other platforms', () => {
    const builds = steps.filter((step) => /exec tauri build/.test(step))
    const mac = builds.find((step) => step.includes("if: runner.os == 'macOS'"))
    expect(mac, 'macOS must override the default app,dmg bundles').toBeDefined()
    // Through `tee`, for the linker's warnings (the oldest-macOS check reads the log), and with `pipefail` so a failed build still fails
    expect(mac).toContain('set -o pipefail\n')
    expect(mac).toContain('pnpm --filter @cc/desktop exec tauri build --bundles app 2>&1 | tee "$RUNNER_TEMP/tauri-build.log"\n')
    const others = builds.find((step) => step.includes("if: runner.os != 'macOS'"))
    expect(others).toContain('run: pnpm --filter @cc/desktop exec tauri build\n')
    expect(others).toContain('APPIMAGE_EXTRACT_AND_RUN: 1')
    expect(builds).toHaveLength(2)
  })

  it('uploads the executable-preserving app archive without expecting a DMG', () => {
    const mac = bundle.split('- target: darwin-arm64\n')[1]?.split('- target:')[0] ?? ''
    expect(mac).toContain('apps/desktop/src-tauri/target/release/bundle/macos/Centralu-app.tar.gz')
    expect(mac).not.toContain('.dmg')
    const tar = steps.find((step) => step.startsWith('name: Tar the .app\n'))
    expect(tar).toContain("if: runner.os == 'macOS'")
    expect(tar).toContain('run: tar czf Centralu-app.tar.gz ./*.app')
    const upload = steps.find((step) => step.includes('name: centralu-${{ matrix.target }}\n'))
    expect(upload).toContain('path: ${{ matrix.artifacts }}')
    expect(upload).toContain('if-no-files-found: error')
  })
})

/*
 * Which jobs a commit needs (2026-10-17): `changes` answers from the files it changes, and each job a commit cannot
 * affect is left out. A left-out job must still report the check a required set waits for.
 *
 * Two tiers (2026-10-18): a pull request runs the quick tier (`changes`, `verify`, the Windows unit tests, the macOS tests), every
 * other run the full one. Every other job waits on `changes`, and on a quick run neither it nor its stand-in runs.
 * A draft pull request (#1066: a stack's lower PRs are drafts) runs `changes` alone.
 */
describe('CI leaves out the jobs a commit cannot affect, and every check still reports', () => {
  const jobs = workflow.split(/^jobs:\n/m)[1]!.split(/(?=^ {2}[\w-]+:\n)/m).map((b) => ({ id: /^ {2}([\w-]+):/.exec(b)![1]!, body: b }))
  const job = (id: string) => jobs.find((j) => j.id === id)!
  const gate = (body: string) => /^ {4}if: needs\.changes\.outputs\.(\w+) == '(true|false)'$/m.exec(body)
  const names = (body: string) => workflowCheckNames(`jobs:\n${body}`).names.sort()

  it('runs only changes, verify and the Windows unit tests on a quick run, and gates every other job on an answer of `changes`', () => {
    const gated = Object.fromEntries(jobs.filter((j) => gate(j.body)?.[2] === 'true').map((j) => [j.id, gate(j.body)![1]]))
    expect(gated).toEqual({
      // The quick tier: what catches most problems cheaply (the Windows unit tests: build.yml's comment has the numbers)
      verify: 'quick',
      'verify-tests': 'quick',
      'windows-tests-unit': 'quick',
      // The host's tests on the release's own Mac, so a macOS-only difference fails the pull request (#1704)
      'macos-tests': 'quick',
      'full-tier': 'full',
      bundle: 'bundle',
      'content-verify': 'host',
      'windows-tests': 'full',
      'e2e-chromium': 'code',
      'ux-tasks': 'code',
      'host-tests-remote-node': 'remote_node',
      keeper: 'host',
      'keeper-linux': 'host',
    })
    expect(jobs.some((j) => j.id === 'e2e-skipped')).toBe(false)
    // WebKit e2e on every full run, documents only included (owner decisions of 2026-10-11 and 2026-10-18), and on a merge
    // queue batch that changes more than documents (#2729), as Chromium's
    expect(job('e2e').body).toMatch(/^ {4}if: needs\.changes\.outputs\.full == 'true' \|\| \(needs\.changes\.outputs\.batch == 'true' && needs\.changes\.outputs\.code == 'true'\)$/m)
    for (const id of [...Object.keys(gated), 'e2e']) expect(job(id).body).toMatch(/^ {4}needs: changes$/m)
    // Every job but `changes`, the report (which waits on the e2e jobs), the fail fast (which waits on `verify`) and the
    // macOS shards' result (gated with `!cancelled()`, below) has a gate: nothing else runs on a draft
    const ungated = jobs.filter((j) => !gate(j.body)).map((j) => j.id)
    expect(ungated.sort()).toEqual(['changes', 'e2e', 'e2e-report', 'fail-fast', 'macos-tests-result'])
    expect(job('changes').body).toMatch(/^ {6}quick: \$\{\{ steps\.classify\.outputs\.quick \}\}$/m)
    expect(job('e2e-report').body).toMatch(/^ {4}needs: \[e2e, e2e-chromium\]$/m)
    expect(job('changes').body).toMatch(/^ {6}full: \$\{\{ steps\.classify\.outputs\.full \}\}$/m)
  })

  // What the merge queue and the release read to tell a full run from a quick one (project.json ci.fullTier)
  it('has a job that passes on a full run only, under the check name the board reads', () => {
    const board = JSON.parse(readFileSync(new URL('../.centralu/apps/project-board/project.json', import.meta.url), 'utf8')) as { ci: { fullTier: string } }
    const marker = job('full-tier').body
    expect(names(marker)).toEqual([board.ci.fullTier])
    expect(gate(marker)?.slice(1)).toEqual(['full', 'true'])
    expect(marker).not.toMatch(/continue-on-error|always\(\)/)
  })

  // #2153: as one job, `pnpm verify` took up to 17.9 of its 20 minutes, 15 of them vitest
  it('runs every part of `pnpm verify` on Linux: the lint and types in `verify`, the tests in shards beside it', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }
    const parts = pkg.scripts.verify!.split(' && ')
    // A part added to `pnpm verify` must be placed in one of the two jobs: this list is what they run
    expect(parts).toEqual(['pnpm lint', 'pnpm depcruise', 'pnpm typecheck', 'pnpm test'])
    expect(pkg.scripts.test).toBe('vitest run')
    const checks = job('verify').body
    expect(names(checks)).toEqual(['verify'])
    for (const run of parts.slice(0, -1)) expect(checks).toContain(`run: ${run}\n`)
    expect(checks).not.toContain('pnpm verify')
    const tests = job('verify-tests').body
    expect(tests).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m)
    const shards = Number(/^ {8}shards: \[(\d+)\]$/m.exec(tests)?.[1])
    expect(shards).toBeGreaterThan(1)
    expect(/^ {8}shard: \[([\d, ]+)\]$/m.exec(tests)?.[1]).toBe(Array.from({ length: shards }, (_, i) => i + 1).join(', '))
    expect(names(tests)).toEqual(Array.from({ length: shards }, (_, i) => `verify (vitest ${i + 1}/${shards})`))
    // Every test file but styles.test.ts (os-tests.ts `linuxTests`: the verify job runs all of it, and a shard built the app a
    // second time), this shard's share by Linux's measured times; each shard keeps its times for the weekly refresh
    const pick = tests.indexOf('run: pnpm exec tsx tooling/os-tests.ts --linux --shard ${{ matrix.shard }}/${{ matrix.shards }} --out "$RUNNER_TEMP/linux-tests.txt"\n')
    const run = tests.indexOf('run: pnpm exec vitest run --reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/vitest-times.json"\n')
    expect(pick).toBeGreaterThan(-1)
    expect(run).toBeGreaterThan(pick)
    expect(tests.slice(pick, run)).toContain('CC_TEST_FILES: ${{ runner.temp }}/linux-tests.txt\n')
    expect(tests).not.toMatch(/vitest run[^\n]*--shard/)
    expect(tests.slice(run)).toMatch(/- name: Upload the test times\n {8}if: \$\{\{ !cancelled\(\) \}\}\n {8}uses: actions\/upload-artifact@/)
    expect(tests.slice(run)).toContain('name: linux-test-times-${{ matrix.shard }}\n')
    expect(LINUX_LEFT_OUT).toBe('tooling/styles.test.ts')
    expect(checks).toContain('run: pnpm exec vitest run tooling/styles.test.ts\n')
    // The quality ratchet over the whole tree (#2747): pre-pr's check reads one branch, and a batch of two can raise a number
    expect(checks).toContain('run: pnpm quality\n')
    // Both read main's history (the lint allowlists against main's, #1339), and fail when it is missing
    for (const body of [checks, tests]) {
      expect(body).toMatch(/fetch-depth: 0\n {10}filter: blob:none\n/)
      expect(body).toContain('CC_LINT_BASE: origin/main\n')
    }
    // The merge queue lands a quick run only once every check of these passed
    const board = JSON.parse(readFileSync(new URL('../.centralu/apps/project-board/project.json', import.meta.url), 'utf8')) as { ci: { quickChecks: string[] } }
    expect(board.ci.quickChecks).toEqual(expect.arrayContaining(['verify', 'verify (vitest *)']))
  })

  // #1035: the one Windows job was the longest of every run, 15 of its 16.5 minutes the unit tests
  it('runs the Windows unit tests in shards beside lint and types, under the check name required sets know', () => {
    const checks = job('windows-tests').body
    expect(names(checks)).toEqual(['windows tests'])
    for (const run of ['pnpm lint', 'pnpm depcruise', 'pnpm typecheck']) expect(checks).toContain(`run: ${run}\n`)
    expect(checks).not.toContain('pnpm test')
    const unit = job('windows-tests-unit').body
    const shards = Number(/^ {8}shards: \[(\d+)\]$/m.exec(unit)?.[1])
    expect(shards).toBeGreaterThan(1)
    expect(/^ {8}shard: \[([\d, ]+)\]$/m.exec(unit)?.[1]).toBe(Array.from({ length: shards }, (_, i) => i + 1).join(', '))
    expect(names(unit)).toEqual(Array.from({ length: shards }, (_, i) => `windows tests (vitest ${i + 1}/${shards})`))
    // The weekly refresh waits for every shard's report: its list is this matrix's (#2167 went from two to three); it fetches the
    // macOS and Linux shards' reports by their matrices' lists too
    const weekly = parseDocument(readFileSync(new URL('../.github/workflows/test-durations.yml', import.meta.url), 'utf8')).toJS() as { jobs: Record<string, { steps: { env?: Record<string, string> }[] }> }
    const listOf = (name: string) => weekly.jobs.refresh!.steps.flatMap((s) => (s.env?.[name] === undefined ? [] : [String(s.env[name])]))
    const matrixOf = (id: string) => /^ {8}shard: \[([\d, ]+)\]$/m.exec(job(id).body)?.[1]?.replace(/,/g, '')
    const lists = listOf('UNIT_SHARDS')
    expect(lists.length).toBe(2)
    for (const l of lists) expect(l).toBe(Array.from({ length: shards }, (_, i) => i + 1).join(' '))
    expect(listOf('MAC_SHARDS')).toEqual([matrixOf('macos-tests')])
    expect(listOf('LINUX_SHARDS')).toEqual([matrixOf('verify-tests')])
    expect(unit).toMatch(/^ {4}runs-on: windows-2022$/m)
    expect(unit).toContain('CC_DATA_DIR: ${{ runner.temp }}')
  })

  // #1599: Windows runs the tests that touch the OS, picked by the OS layer's rule and split by measured time;
  // Linux (`verify`) runs them all
  it('runs on Windows the tests the OS layer picks, each shard its time-balanced half, and every test on Linux', () => {
    const unit = job('windows-tests-unit').body
    const pick = unit.indexOf('run: pnpm exec tsx tooling/os-tests.ts --shard ${{ matrix.shard }}/${{ matrix.shards }} --out "${{ runner.temp }}\\os-tests.txt"\n')
    const test = unit.indexOf('run: pnpm exec vitest run --reporter=default --reporter=json --outputFile.json="${{ runner.temp }}\\vitest-times.json"\n')
    expect(pick).toBeGreaterThan(-1)
    expect(test).toBeGreaterThan(pick)
    expect(unit.slice(pick, test)).toContain('CC_TEST_FILES: ${{ runner.temp }}\\os-tests.txt\n')
    // The shard's list is already its half: vitest's own --shard would halve it again
    expect(unit).not.toMatch(/vitest run[^\n]*--shard/)
    // Each shard keeps its file times, which refresh tooling/test-durations.json, even when a test failed
    const keep = unit.slice(test)
    expect(keep).toMatch(/- name: Upload the test times\n {8}if: \$\{\{ !cancelled\(\) \}\}\n {8}uses: actions\/upload-artifact@/)
    expect(keep).toContain('name: windows-test-times-${{ matrix.shard }}\n')
    expect(keep).toContain('path: ${{ runner.temp }}\\vitest-times.json\n')
    // Nowhere else is the selection used: the Linux shards run every test (`--linux`; they, the macOS job and the remote Node's Windows shards below list their own)
    expect(job('verify').body).not.toMatch(/CC_TEST_FILES|os-tests/)
    expect(workflow.match(/CC_TEST_FILES/g)).toHaveLength(4)
  })

  // #1704: no CI job ran a unit test on a Mac, so macOS-only differences failed the release rehearsal instead of the pull request
  it("runs the host's tests on the release's own Mac and Node, a small set in the quick tier and the whole host when the host's tests changed, and lands nothing without it", () => {
    const mac = job('macos-tests').body
    // #2167: as one job it was the last of 7 of 10 merge batches; in shards, each a share of either tier's set
    const shards = Number(/^ {8}shards: \[(\d+)\]$/m.exec(mac)?.[1])
    expect(shards).toBeGreaterThan(1)
    expect(/^ {8}shard: \[([\d, ]+)\]$/m.exec(mac)?.[1]).toBe(Array.from({ length: shards }, (_, i) => i + 1).join(', '))
    expect(names(mac)).toEqual(Array.from({ length: shards }, (_, i) => `macos tests (vitest ${i + 1}/${shards})`))
    const release = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
    const darwin = /- target: darwin-arm64\n\s+runner: (\S+)/.exec(release)![1]
    expect(mac).toMatch(new RegExp(`^ {4}runs-on: ${darwin}$`, 'm'))
    // The Node the release's platform jobs run `pnpm verify` on
    // (the job passes no Node of its own: it takes the setup action's default)
    const nodeOf = (text: string) => /(?:node-version|default): '?(\d+)/.exec(text)![1]
    expect(mac).toContain('uses: ./.github/actions/setup\n')
    expect(mac).not.toContain('node-version')
    expect(nodeOf(readFileSync(new URL('../.github/actions/setup/action.yml', import.meta.url), 'utf8'))).toBe(nodeOf(release.slice(release.indexOf('\n  platform:\n'))))
    // Never the real data folder (AGENTS.md)
    expect(mac.match(/CC_DATA_DIR: \$\{\{ runner\.temp \}\}\//g)).toHaveLength(2)
    // Three answers of `host_tests`: off (the quick tier) the small set, true the whole host, false (a full run it cannot affect) neither
    const quick = mac.slice(mac.indexOf('id: quick'), mac.indexOf('id: full'))
    const full = mac.slice(mac.indexOf('id: full'))
    expect(quick).toContain("if: needs.changes.outputs.host_tests == 'off'")
    expect(full).toContain("if: needs.changes.outputs.host_tests == 'true'")
    // Only the tests that reach the OS, picked as Windows picks them (plus the temp-folder tests), within the host, the
    // protocol, common and tooling/ (`MAC_TESTS`): the pure ones run on Linux
    expect([...MAC_TESTS]).toEqual(['packages/agent-host', 'packages/protocol', 'packages/common', 'tooling/'])
    expect(full).toContain('CC_TEST_FILES: ${{ runner.temp }}/os-tests.txt\n')
    // The full set: this shard's share by the Mac's measured times (#2697), not vitest's count; the quick set by count (#2167)
    expect(mac).toContain('run: pnpm exec tsx tooling/os-tests.ts --macos --shard ${{ matrix.shard }}/${{ matrix.shards }} --out "$RUNNER_TEMP/os-tests.txt"\n')
    expect(mac.indexOf('os-tests.ts --macos')).toBeLessThan(mac.indexOf('id: full'))
    expect(full).not.toMatch(/vitest run[^\n]*--shard/)
    expect(quick).toContain('pnpm exec vitest run --shard=${{ matrix.shard }}/${{ matrix.shards }} ')
    // Each shard keeps its file times, even when a test failed
    expect(mac).toMatch(/- name: Upload the test times\n {8}if: \$\{\{ !cancelled\(\) \}\}\n {8}uses: actions\/upload-artifact@/)
    expect(mac).toContain('name: macos-test-times-${{ matrix.shard }}\n')
    // tooling/styles.test.ts fails in CI unless told which job compares the bundle with main's
    expect(full).toContain('CC_BUNDLE_COMPARED_BY: verify')
    // vitest takes each argument as a part of a test file's path and leaves out, without a word, one that matches none
    const filters = quick.split('\n').map((l) => l.trim()).filter((l) => /^(packages|tooling)\//.test(l))
    expect(filters.length).toBeGreaterThan(5)
    const files = execFileSync('git', ['ls-files'], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' }).split('\n')
    const tests = files.filter((f) => /\.test\.(ts|tsx)$/.test(f))
    for (const f of filters) expect(tests.some((t) => t.includes(f)), `${f} matches no test file`).toBe(true)
    // The tooling tests that failed on a Mac and nowhere else (#1695: a SIGTERM hang, macOS's /var -> /private/var link)
    for (const f of ['tooling/e2e-lock', 'tooling/screen-protocol-rules', 'tooling/launcher-']) expect(filters, f).toContain(f)
    // A landing condition under the name it had before the split (#2167), which a board started before it waits for
    // (project.json ci.quickChecks, read once at start): one job that passes only when every shard did, and runs whenever they may
    const board = JSON.parse(readFileSync(new URL('../.centralu/apps/project-board/project.json', import.meta.url), 'utf8')) as { ci: { quickChecks: string[] } }
    expect(board.ci.quickChecks).toContain('macos tests')
    const result = job('macos-tests-result').body
    expect(names(result)).toEqual(['macos tests'])
    expect(result).toContain('needs: [changes, macos-tests]\n')
    expect(result).toContain("if: ${{ !cancelled() && needs.changes.outputs.quick == 'true' }}\n")
    expect(mac).toContain("if: needs.changes.outputs.quick == 'true'\n")
    expect(result).toContain('SHARDS: ${{ needs.macos-tests.result }}\n')
    expect(result).toContain('[ "$SHARDS" = success ]\n')
    expect(result).toContain(`- name: ${SHARDS_STEP}\n`)
  })

  // The board reads a failure of this step as the network's only for this name (run-failure.mjs CRATES_STEP); a crate fetched in a
  // build or test step instead fails there, which reads as the commit's. Every job that sets Rust up is held to it, whatever then runs
  // cargo (a test, clippy, `+stable`, tauri through pnpm or an action), since a rule by command name misses the ones it does not list.
  it('fetches the crates in a step the board knows, right after a job sets Rust up', () => {
    type Step = { name?: string; uses?: string; run?: string }
    const setsRustUp = (s: Step) => /^(?:dtolnay\/rust-toolchain|swatinem\/rust-cache)@/.test(s.uses ?? '')
    /** The jobs that set Rust up and do not fetch the crates in the step right after */
    const unfetched = (jobs: Record<string, { steps?: Step[] }>) =>
      Object.entries(jobs)
        .filter(([, j]) => (j.steps ?? []).some(setsRustUp))
        .filter(([, j]) => {
          const steps = j.steps ?? []
          const next = steps[steps.findLastIndex(setsRustUp) + 1]
          return next?.name !== CRATES_STEP || !/^cargo fetch --locked --manifest-path \S+\/Cargo\.toml$/.test(next?.run ?? '')
        })
        .map(([id]) => id)
    const jobs = (parseDocument(workflow).toJS() as { jobs: Record<string, { steps?: Step[] }> }).jobs
    expect(Object.keys(jobs).filter((id) => (jobs[id]!.steps ?? []).some(setsRustUp)).sort()).toEqual(['bundle', 'content-verify', 'keeper', 'keeper-linux'])
    expect(unfetched(jobs)).toEqual([])
    const toolchain = { uses: 'dtolnay/rust-toolchain@6bed0761d98439e5a578e2877258200ad565ba87' }
    expect(unfetched({ lint: { steps: [toolchain, { run: 'cargo clippy --manifest-path a/Cargo.toml' }] } })).toEqual(['lint'])
    expect(unfetched({ late: { steps: [toolchain, { run: 'pnpm install' }, { name: CRATES_STEP, run: 'cargo fetch --locked --manifest-path a/Cargo.toml' }] } })).toEqual(['late'])
    expect(unfetched({ unlocked: { steps: [toolchain, { name: CRATES_STEP, run: 'cargo fetch --manifest-path a/Cargo.toml' }] } })).toEqual(['unlocked'])
    expect(unfetched({ ok: { steps: [toolchain, { name: CRATES_STEP, run: 'cargo fetch --locked --manifest-path a/Cargo.toml' }, { run: 'cargo +stable test' }] } })).toEqual([])
  })

  // #2196: the report job's upload is named for the board, which reads its failure as its shards' (no report exists when every shard failed in setup)
  it("names the step of `e2e report` that keeps the merged report for the board, and keeps its upload failing when there is nothing to keep", () => {
    const body = job('e2e-report').body
    expect(body).toContain(`- name: ${REPORT_STEP}\n        uses: actions/upload-artifact@`)
    expect(body).toContain('if-no-files-found: error\n')
  })

  /*
   * #2187, run 42934168081: the merge queue cancelled a pull request's own run for its batch, and the shards' result, run
   * under `always()`, reported that cancel as a failed `macos tests`. The queue lands such a member only when every check
   * of its own run that did not pass is cancelled or skipped (`onlyCancelledByBatch`), so the green batch could not land
   * it. The job's `if` is read here term by term (a term this does not know fails the test, rather than being guessed)
   */
  it("skips the macOS shards' result in a cancelled run, and fails it when a shard failed or timed out in one that was not", () => {
    const cond = /^ {4}if: (?:\$\{\{ )?(.+?)(?: \}\})?$/m.exec(job('macos-tests-result').body)![1]!
    const runs = (runCancelled: boolean) =>
      cond.split(' && ').every((term) => {
        const known: Record<string, boolean> = { 'always()': true, '!cancelled()': !runCancelled, "needs.changes.outputs.quick == 'true'": true }
        if (!(term in known)) throw new Error(`a term of the shards' result's if this test does not know: ${term}`)
        return known[term]!
      })
    // Its one step passes only when the shards did. A job whose `if` is false is reported skipped (cancelled, in a run
    // GitHub cancelled before it was looked at, passes the queue's rule all the same)
    const result = (shards: string, runCancelled: boolean) => (!runs(runCancelled) ? 'skipped' : shards === 'success' ? 'success' : 'failure')
    const check = (name: string, conclusion: string, suiteId: number) => ({ kind: 'run', name, status: 'completed', conclusion, suiteId })

    // (a) The run the queue cancelled for a batch (suite 51): the shards cancelled, and their result no failure
    const cancelled = [check('macos tests (vitest 1/2)', 'cancelled', 51), check('macos tests (vitest 2/2)', 'cancelled', 51), check('macos tests', result('cancelled', true), 51)]
    expect(onlyCancelledByBatch(cancelled, [51])).toBe(true)

    // (b) A run nobody cancelled: a shard that failed, timed out or was cancelled alone fails the result…
    for (const shards of ['failure', 'cancelled']) expect(result(shards, false), shards).toBe('failure')
    expect(result('success', false)).toBe('success')
    expect(onlyCancelledByBatch([check('macos tests', result('failure', false), 52)], [51])).toBe(false)
    // …and the run is blamed on the shard, as before: the result's own step is no cause
    const aggregate = { id: 2, name: 'macos tests', conclusion: 'failure', steps: [{ name: SHARDS_STEP, conclusion: 'failure' }], notes: [] }
    const shard = (conclusion: string, notes: string[]) => ({ id: 1, name: 'macos tests (vitest 1/2)', conclusion, steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'pnpm test (the tests that touch the OS)', conclusion }], notes })
    expect(classifyRun({ conclusion: 'failure' }, [shard('failure', []), aggregate])).toMatchObject({ real: true, cause: 'test', job: { name: 'macos tests (vitest 1/2)' } })
    const timedOut = classifyRun({ conclusion: 'failure' }, [shard('cancelled', ['The job has exceeded the maximum execution time of 25m0s']), aggregate])
    expect(timedOut).toMatchObject({ real: false, cause: 'timeout', job: { name: 'macos tests (vitest 1/2)' } })
  })

  // 2026-10-19 (owner): Playwright retries a failed test, not the shard, and a pass on the retry is named, not hidden
  it('runs each e2e shard once, retrying a failed test inside Playwright, and names every test that passed only on retry', () => {
    const config = readFileSync(new URL('../e2e/playwright.config.ts', import.meta.url), 'utf8')
    expect(config).toContain('retries: process.env.CI ? 1 : 0,')
    expect(config).toContain("['./flaky-report.ts']")
    for (const id of ['e2e', 'e2e-chromium']) {
      const body = job(id).body
      const step = body.slice(body.indexOf('- name: pnpm e2e'))
      expect(step, id).toMatch(/^ {8}id: e2e$/m)
      // One run of the shard: the whole-shard retry (#1035) is gone with its first-attempt artifact
      expect(step, id).toMatch(/^ {8}run: bash \.github\/scripts\/e2e-shard\.sh \$\{\{ matrix\.shard \}\} \$\{\{ matrix\.shards \}\}$/m)
      expect(step, id).not.toContain('PLAYWRIGHT_BLOB_OUTPUT_NAME')
      expect(body, id).not.toContain('e2e-first-attempt')
      expect(body, id).toMatch(/^ {4}outputs:\n {6}(?:#.*\n {6})?flaky: \$\{\{ steps\.e2e\.outputs\.flaky \}\}$/m)
    }
    // The script runs the replay's share and the rest's, each with the reporters and a blob name of its own
    const shard = readFileSync(new URL('../.github/scripts/e2e-shard.sh', import.meta.url), 'utf8')
    expect(shard).toContain('pnpm e2e "${affected[@]}" --shard="$shard/$shards" --reporter=list,blob,./e2e/flaky-report.ts --trace=retain-on-failure')
    expect(shard).toContain('[ "${E2E_AFFECTED:-}" = true ] && affected=(--affected)')
    expect(shard).toContain('name="report-$shard.zip"')
    expect(shard).toContain('name="report-$shard-replay.zip"')
    expect(shard).toMatch(/for part in skip only/)
    const report = job('e2e-report').body
    for (const id of ['e2e', 'e2e-chromium']) {
      expect(report).toContain(`needs.${id}.result == 'failure'`)
      expect(report).toContain(`needs.${id}.outputs.flaky == 'true'`)
    }
    expect(report).toMatch(/E2E_FLAKY_LABEL="\$engine" .*merge-reports --reporter html,\.\/e2e\/flaky-report\.ts /)
    expect(workflow).toContain('pattern: e2e-blob-*')
  })

  // The merge queue reads a shard that GitHub never created as a hole, and the stand-in must report the names the shards do
  it('cuts both engines, and the Chromium stand-in, into the same shards', () => {
    const matrix = (id: string) => {
      const body = job(id).body
      const shards = Number(/^ {8}shards: \[(\d+)\]$/m.exec(body)?.[1])
      expect(/^ {8}shard: \[([\d, ]+)\]$/m.exec(body)?.[1], id).toBe(Array.from({ length: shards }, (_, i) => i + 1).join(', '))
      return shards
    }
    const shards = matrix('e2e')
    expect(shards).toBeGreaterThan(1)
    expect(matrix('e2e-chromium')).toBe(shards)
    expect(matrix('e2e-chromium-skipped')).toBe(shards)
  })

  // 2026-10-19 (owner): one e2e shard hung 35 minutes and held a merge batch; GitHub's default limit is 6 hours
  it("gives every job that does real work a time limit near its slowest green run, the e2e shards 25 minutes (the browser install's 9 at worst, #1503, and 12 for the tests)", () => {
    const limit = (id: string) => Number(/^ {4}timeout-minutes: (\d+)$/m.exec(job(id).body)?.[1])
    // A job with only an echo (the stand-ins, `full tier`) or `changes` needs none
    const working = jobs.filter((j) => j.id !== 'changes' && !/^ {6}- run: echo /m.test(j.body) && !/^ {4}steps:\n {6}- run: echo [^\n]*\n*$/.test(j.body))
    expect(working.map((j) => j.id).sort()).toEqual(['bundle', 'content-verify', 'e2e', 'e2e-chromium', 'e2e-report', 'fail-fast', 'host-tests-remote-node', 'keeper', 'keeper-linux', 'macos-tests', 'macos-tests-result', 'ux-tasks', 'verify', 'verify-tests', 'windows-tests', 'windows-tests-unit'])
    for (const j of working) expect(limit(j.id), j.id).toBeGreaterThan(0)
    expect(limit('e2e')).toBe(25)
    expect(limit('e2e-chromium')).toBe(25)
    expect(limit('ux-tasks')).toBe(20)
    for (const j of working) expect(limit(j.id), j.id).toBeLessThanOrEqual(30)
  })

  // #1503: three e2e shards were cancelled at their 15 minute limit inside `playwright install --with-deps`, which downloaded
  // about 140 apt packages from a slow mirror (usually 20 to 45 s, 244 to 893 s on some shards), before any test ran. The
  // install is its own steps now, each limited and retried once, and the tests keep a limit of their own, so a slow
  // mirror costs a retry and not the shard. A container image with the browsers was tried first and does not fit: it has
  // no make or g++, which node-pty and better-sqlite3 need at `pnpm install`.
  it("installs the browser of every job that runs one in steps of its own: cached by Playwright's version, each try limited, one retry, the tests limited apart", () => {
    const browserJobs = [
      { id: 'e2e', browser: 'webkit', Browser: 'WebKit', tests: 'pnpm e2e', testLimit: 12 },
      { id: 'e2e-chromium', browser: 'chromium', Browser: 'Chromium', tests: 'pnpm e2e', testLimit: 12 },
      { id: 'ux-tasks', browser: 'webkit', Browser: 'WebKit', tests: 'pnpm ux', testLimit: 5 },
    ]
    // The apt packages are cached by the runner image (its OS and version) and Playwright's version, and by browser: the
    // two browsers need different packages, so they do not share an entry
    const debsKey = (browser: string) =>
      `apt-debs-\${{ runner.os }}-\${{ steps.image.outputs.name }}-playwright-\${{ steps.playwright.outputs.version }}-${browser}`
    for (const { id, browser, Browser, tests, testLimit } of browserJobs) {
      const body = job(id).body
      const start = body.indexOf("      - name: Read Playwright's version\n")
      const end = body.indexOf(`      - name: ${tests}`)
      expect(start, id).toBeGreaterThan(0)
      expect(end, id).toBeGreaterThan(start)
      expect(body.slice(start, end), id).toBe(
        [
          "      - name: Read Playwright's version",
          '        id: playwright',
          `        run: echo "version=$(pnpm exec playwright --version | cut -d' ' -f2)" >> "$GITHUB_OUTPUT"`,
          '',
          '      - name: Read the runner image',
          '        id: image',
          '        run: echo "name=${ImageOS:-unknown}-${ImageVersion:-unknown}" >> "$GITHUB_OUTPUT"',
          '',
          '      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0',
          '        with:',
          '          path: ~/.cache/ms-playwright',
          `          key: playwright-\${{ runner.os }}-\${{ steps.playwright.outputs.version }}-${browser}`,
          '',
          '      - name: Restore the apt packages of an earlier run',
          '        id: debs',
          '        uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0',
          '        with:',
          '          path: ${{ runner.temp }}/apt-debs',
          `          key: ${debsKey(browser)}`,
          '',
          '      - name: Put the apt packages where apt looks',
          '        run: bash .github/scripts/apt-deb-cache.sh restore "$RUNNER_TEMP/apt-debs"',
          '',
          `      - name: Install ${Browser} system libraries`,
          '        id: libraries',
          '        timeout-minutes: 3',
          '        continue-on-error: true',
          `        run: bash .github/scripts/apt-deb-cache.sh install "$RUNNER_TEMP/apt-debs" || pnpm exec playwright install-deps ${browser}`,
          '',
          `      - name: Install ${Browser} system libraries, second try`,
          "        if: steps.libraries.outcome == 'failure'",
          '        timeout-minutes: 3',
          '        run: |',
          '          bash .github/scripts/stop-leftover-apt.sh',
          '          sudo dpkg --configure -a || true',
          '          bash .github/scripts/apt-fallback-mirror.sh',
          `          pnpm exec playwright install-deps ${browser}`,
          '',
          '      - name: Keep the apt packages this run downloaded',
          '        id: kept',
          "        if: steps.debs.outputs.cache-hit != 'true'",
          '        run: bash .github/scripts/apt-deb-cache.sh save "$RUNNER_TEMP/apt-debs"',
          '',
          '      - uses: actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0',
          "        if: steps.debs.outputs.cache-hit != 'true' && steps.kept.outputs.count != '0'",
          '        with:',
          '          path: ${{ runner.temp }}/apt-debs',
          `          key: ${debsKey(browser)}`,
          '',
          `      - name: Install ${Browser}`,
          '        timeout-minutes: 3',
          `        run: pnpm exec playwright install ${browser}`,
          '',
          '',
        ].join('\n'),
      )
      // The tests keep a budget of their own, whatever the install took
      const step = body.slice(end).split(/^ {6}- /m)[1]!
      expect(step, id).toMatch(new RegExp(`^ {8}(?:id: e2e\\n {8})?timeout-minutes: ${testLimit}$`, 'm'))
    }
    // The old one-step install, with the system libraries inside the tests' budget, is gone
    expect(workflow).not.toMatch(/--with-deps/)
    expect(workflow.match(/playwright install-deps /g)).toHaveLength(browserJobs.length * 2)
  })

  // #1592, #1597 (2026-10-26): both tries of the system libraries' install, 3 minutes each, timed out on the mirror on
  // main and in a merge batch, with the limits and the retry of #1503 in place. The 140 packages (117 MB) are not
  // downloaded any more when an earlier run of the same runner image and Playwright version has them: their .deb files
  // are cached, put into apt's archive folder before the install and saved right after it, not at the end of the job
  // (a failed test run must not keep the cache from filling).
  it("caches the .deb files of the browsers' system libraries, restored before the install and saved right after it", () => {
    const script = readFileSync(new URL('../.github/scripts/apt-deb-cache.sh', import.meta.url), 'utf8')
    expect(script).toContain('archives=${APT_ARCHIVES:-/var/cache/apt/archives}')
    expect(script).toContain('docker-clean')
    expect(script).toContain('echo "count=$(count "$dir")" >> "$GITHUB_OUTPUT"')
    // Neither direction may fail a job: a cache that cannot be used leaves the install as slow as it was
    expect(script).toMatch(/^exit 0$/m)
    // A hit installs the cached files without reading the package lists (1 min 50 s on a slow mirror), and only them
    expect(script).toContain('apt-get install -y --no-install-recommends --no-download "$dir"/*.deb')
    for (const id of ['e2e', 'e2e-chromium', 'ux-tasks']) {
      const body = job(id).body
      const at = (text: string) => body.indexOf(text)
      const order = [
        '- name: Read the runner image',
        '- name: Restore the apt packages of an earlier run',
        '- name: Put the apt packages where apt looks',
        'id: libraries',
        'system libraries, second try',
        '- name: Keep the apt packages this run downloaded',
        '- uses: actions/cache/save@',
      ].map(at)
      expect(order, id).not.toContain(-1)
      expect(order, id).toEqual([...order].sort((a, b) => a - b))
      // The restore and the save are the one entry, found by an exact key and never by a prefix: another image's packages are not wanted
      expect(body, id).not.toContain('restore-keys')
      // A hit is not saved again, an empty folder is not saved (it would be a hit that restores nothing), and nothing
      // is saved after a failed install (the steps' own success() condition)
      expect(body.match(/if: steps\.debs\.outputs\.cache-hit != 'true'$/gm), id).toHaveLength(1)
      expect(body.match(/if: steps\.debs\.outputs\.cache-hit != 'true' && steps\.kept\.outputs\.count != '0'$/gm), id).toHaveLength(1)
    }
    // Only the Linux browser jobs: the macOS and Windows jobs install no system libraries
    expect(workflow.match(/apt-deb-cache\.sh (?:restore|save)/g)).toHaveLength(6)
    expect(workflow.match(/actions\/cache\/(?:restore|save)@/g)).toHaveLength(6)
  })

  // #1259: changes land after the fast tier, so every push to main needs its full run to the end; a pull request's are superseded
  it("never cancels a run on main for a newer push, and still supersedes a branch's or pull request's run", () => {
    const block = /^concurrency:\n((?: {2}.*\n)+)/m.exec(workflow)?.[1] ?? ''
    expect(block).toContain("cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}")
    expect(block).toMatch(/^ {2}group: build-\$\{\{ github\.ref \}\}/m)
  })

  // 2026-10-19 (owner): a failed verify was heard only after every e2e shard had finished, about 10 minutes later
  it('cancels the rest of a manual run once verify has failed, from a job of its own, as `changes` says', () => {
    const ff = job('fail-fast').body
    expect(names(ff)).toEqual(['fail fast'])
    // `verify` is two jobs since #2153: the lint and types, and the test shards; either failing cancels the run
    expect(ff).toMatch(/^ {4}needs: \[changes, verify, verify-tests\]$/m)
    expect(ff).toContain("if: ${{ !cancelled() && (needs.verify.result == 'failure' || needs.verify-tests.result == 'failure') && needs.changes.outputs.fail_fast == 'true' }}")
    expect(ff).toMatch(/^ {4}permissions:\n {6}actions: write\n {4}steps:/m)
    // This run, by its id: never another run of the concurrency group
    expect(ff).toContain('RUN_ID: ${{ github.run_id }}')
    expect(ff).toContain('gh run cancel "$RUN_ID"')
    expect(ff).not.toContain('continue-on-error')
    // `verify` itself cancels nothing, so its check stays `failure`: how the queue tells this run from one cancelled for nothing
    expect(job('verify').body).not.toMatch(/run cancel|\/cancel/)
    expect(job('verify-tests').body).not.toMatch(/run cancel|\/cancel/)
    expect(job('changes').body).toMatch(/^ {6}fail_fast: \$\{\{ steps\.classify\.outputs\.fail_fast \}\}$/m)
  })

  it('gives each matrix job the files gate a stand-in with the same checks, run on the other answer only', () => {
    // A job every run of its tier has (`full`, `quick`) has no other answer when that tier runs, and reports nothing when it does not
    for (const j of jobs.filter((x) => gate(x.body)?.[2] === 'true' && !['full', 'quick'].includes(gate(x.body)?.[1] ?? '') && /^ {4}strategy:/m.test(x.body))) {
      const stand = job(`${j.id}-skipped`)
      expect(stand, `${j.id} needs a stand-in`).toBeDefined()
      expect(gate(stand.body)?.slice(1)).toEqual([gate(j.body)![1], 'false'])
      expect(names(stand.body)).toEqual(names(j.body))
      expect(names(j.body).length).toBeGreaterThan(1)
      expect(stand.body).toMatch(/^ {4}runs-on: ubuntu-24.04$/m)
    }
    // A job without a matrix reports `skipped` under its own name, and needs none
    for (const id of ['ux-tasks', 'keeper', 'keeper-linux']) expect(jobs.some((j) => j.id === `${id}-skipped`)).toBe(false)
  })

  // #1066: a lower PR is a draft, and its run was waste; marked ready (its upper closed), it runs again
  it('starts a run when a pull request is marked ready or turned into a draft, besides the usual pull request events', () => {
    expect(workflow).toMatch(/^ {2}pull_request:\n {4}types: \[opened, synchronize, reopened, ready_for_review, converted_to_draft\]\n/m)
  })

  it('asks `changes` with the same rule on every event, a manual run being the one with the `everything` input', () => {
    const changes = job('changes').body
    expect(changes).toContain('run: node .github/scripts/ci-changes.mjs')
    // main and the history back to the merge-base (see changedFiles below)
    expect(changes).toContain('fetch-depth: 0')
    const script = readFileSync(new URL('../.github/scripts/ci-changes.mjs', import.meta.url), 'utf8')
    // One fact of the event, whether a pull request is a draft, and nothing else of it
    expect([...new Set(script.match(/GITHUB_(EVENT|REF|HEAD_REF|BASE_REF)\w*|github\.event/g))]).toEqual(['GITHUB_EVENT_PATH'])
    expect(script).toContain('?.pull_request?.draft === true')
    expect(changes).toContain('EVERYTHING: ${{ inputs.everything }}')
    expect(changes).toContain('DISPATCH_TIER: ${{ inputs.tier }}')
    expect(workflow).toMatch(/^ {2}workflow_dispatch:\n {4}inputs:\n {6}everything:\n/m)
  })
})

describe('what a commit needs, from the files it changes (.github/scripts/ci-changes.mjs)', () => {
  const none = { bundle: false, host: false, host_tests: false, remote_node: false, code: false }
  it.each([
    ['documents only', ['docs/agent-host/README.md', 'README.md', '.github/PULL_REQUEST_TEMPLATE.md'], none],
    ['host tests only', ['packages/agent-host/src/store.test.ts', 'packages/agent-host/src/fake-exe.test-helpers.ts'], { ...none, host_tests: true, remote_node: true, code: true }],
    ['UI scenarios only', ['e2e/control-loop.spec.ts', 'e2e/fixtures/control.ts'], { ...none, code: true }],
    ['tooling tests', ['tooling/launcher-serve.test.ts', 'vitest.config.ts'], { ...none, host_tests: true, remote_node: true, code: true }],
    // Read by the keeper's Rust tests too (host_proc/tests.rs), which only the host jobs run
    ['the Node floor fixture', ['tooling/fixtures/node-floor.json'], { ...none, host: true, host_tests: true, remote_node: true, code: true }],
    ['the window only', ['packages/ui/src/app/App.tsx', 'packages/core/src/grid/grid.ts', 'apps/web/index.html'], { ...none, bundle: true, code: true }],
    ['the host', ['packages/agent-host/src/rpc.ts'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    ['the shell', ['apps/desktop/src-tauri/src/main.rs'], { bundle: true, host: true, host_tests: true, remote_node: false, code: true }],
    ['the workflow', ['.github/workflows/build.yml'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    ['the workflow\'s scripts', ['.github/scripts/ci-changes.mjs'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    // What a build or the type checker reads runs everything, even where tests or the window live
    ['the shared TypeScript config', ['tooling/tsconfig.base.json'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    ['the window\'s TypeScript config', ['packages/ui/tsconfig.json'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    ['the lockfile', ['pnpm-lock.yaml'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    ['a package manifest', ['packages/ui/package.json'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    ['the web build\'s config', ['apps/web/vite.config.ts'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    ['the alias map the builds read', ['tooling/aliases.ts'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    // A document that ships (the app template's) is not a document here
    ['an app template document', ['packages/agent-host/app-template/AGENTS.md'], { bundle: true, host: true, host_tests: true, remote_node: true, code: true }],
    ['nothing', [], none],
  ])('%s', (_what, files, needs) => {
    expect(classify(files)).toEqual(needs)
  })

  /*
   * A file under tooling/ counts as a test, which the keeper jobs skip. One the keeper's Rust tests take in with
   * `include_str!` must still run them, or a change to it alone would never reach the Rust half of its test.
   */
  it('runs the host jobs for every tooling/ file the Rust tests include', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const rust = (dir: string): string[] =>
      (readdirSync(join(root, dir), { recursive: true }) as string[])
        .map((f) => `${dir}/${f.split(sep).join('/')}`)
        .filter((f) => f.endsWith('.rs') && !f.includes('/target/'))
    const included = new Set<string>()
    for (const file of [...rust('apps/desktop/src-tauri/keeper/src'), ...rust('apps/desktop/src-tauri/shell/src'), ...rust('apps/desktop/content-verify')]) {
      for (const m of readFileSync(join(root, file), 'utf8').matchAll(/include_str!\("([^"]+)"\)/g)) {
        const rel = relative(root, resolve(root, dirname(file), m[1]!)).split(sep).join('/')
        if (rel.startsWith('tooling/')) included.add(rel)
      }
    }
    expect([...included]).toContain('tooling/fixtures/node-floor.json')
    for (const f of included) expect(classify([f]).host, f).toBe(true)
  })

  it('runs the quick tier on a pull request, and the full tier on main, on a manual run', () => {
    expect(tierOf({ files: ['packages/agent-host/src/rpc.ts'] }).tier).toBe('quick')
    expect(tierOf({ files: ['docs/a.md'] }).tier).toBe('quick')
    // A build or CI change is still the quick tier: the full one runs in the merge queue's batch
    expect(tierOf({ files: ['.github/workflows/build.yml'] }).tier).toBe('quick')
    expect(tierOf({ files: null, onMain: true }).tier).toBe('full')
    // The merge queue's batch asks for the quick tier (#1259) and runs the checks its files can affect (#2729); a commit on
    // main, or a batch whose files are not known, still runs in full
    expect(tierOf({ files: ['packages/ui/src/a.ts'], dispatch: true, dispatchTier: 'quick' }).tier).toBe('batch')
    expect(tierOf({ files: null, onMain: true, dispatch: true, dispatchTier: 'quick' }).tier).toBe('full')
    expect(tierOf({ files: null, dispatch: true, dispatchTier: 'quick' }).tier).toBe('full')
    expect(tierOf({ files: ['docs/a.md'], dispatch: true }).tier).toBe('full')
    expect(tierOf({ files: null }).tier).toBe('full')
  })

  it('fails fast on a manual run alone, never on main or when the files are not known', () => {
    expect(failFastOf({ files: ['packages/ui/src/a.ts'], dispatch: true })).toBe(true)
    expect(failFastOf({ files: [], dispatch: true })).toBe(true)
    // A pull request's run and main's: every job to its end
    expect(failFastOf({ files: ['packages/ui/src/a.ts'] })).toBe(false)
    expect(failFastOf({ files: null, onMain: true })).toBe(false)
    // A manual run on main, or whose files are not known
    expect(failFastOf({ files: null, onMain: true, dispatch: true })).toBe(false)
    expect(failFastOf({ files: null, dispatch: true })).toBe(false)
  })

  // #1066: a stack's lower PRs are drafts, and the top's run (and the merge queue's batch) proves the stack
  it('runs nothing but changes for a draft pull request, and asks the event last', () => {
    expect(tierOf({ files: ['packages/agent-host/src/rpc.ts'], draft: true }).tier).toBe('none')
    expect(tierOf({ files: ['packages/agent-host/src/rpc.ts'], draft: false }).tier).toBe('quick')
    expect(tierOf({ files: null, onMain: true, draft: true }).tier).toBe('full')
    expect(outputs('none', classify(['packages/agent-host/src/rpc.ts']))).toEqual({ quick: 'off', full: 'off', batch: 'off', bundle: 'off', host: 'off', host_tests: 'off', remote_node: 'off', code: 'off', changed: '', e2e_affected: 'off' })
  })

  it('reads a draft from the event file, and reads anything else as not a draft', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-ci-event-'))
    try {
      const file = (name: string, text: string) => (writeFileSync(join(dir, name), text), join(dir, name))
      expect(draftOf(file('draft.json', JSON.stringify({ pull_request: { draft: true } })))).toBe(true)
      expect(draftOf(file('ready.json', JSON.stringify({ pull_request: { draft: false } })))).toBe(false)
      expect(draftOf(file('push.json', JSON.stringify({ ref: 'refs/heads/main' })))).toBe(false)
      expect(draftOf(file('bad.json', '{'))).toBe(false)
      expect(draftOf(join(dir, 'missing.json'))).toBe(false)
      expect(draftOf(undefined)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('answers off for every group on a quick run, so neither a job nor its stand-in runs', () => {
    const host = classify(['packages/agent-host/src/rpc.ts'])
    expect(outputs('quick', host)).toEqual({ quick: 'true', full: 'off', batch: 'off', bundle: 'off', host: 'off', host_tests: 'off', remote_node: 'off', code: 'off', changed: '', e2e_affected: 'off' })
    expect(outputs('full', host)).toEqual({ quick: 'true', full: 'true', batch: 'off', bundle: 'true', host: 'true', host_tests: 'true', remote_node: 'true', code: 'true', changed: '', e2e_affected: 'off' })
    expect(outputs('full', classify(['docs/a.md']))).toEqual({ quick: 'true', full: 'true', batch: 'off', bundle: 'false', host: 'false', host_tests: 'false', remote_node: 'false', code: 'false', changed: '', e2e_affected: 'off' })
    // Every answer a job's gate reads is one `changes` gives (`fail_fast` is written beside the groups, see failFastOf);
    // `changed` is a list the test jobs read, never a gate
    const gates = new Set([...workflow.matchAll(/needs\.changes\.outputs\.(\w+) == '(true|false)'/g)].map((m) => m[1]))
    expect([...gates].sort()).toEqual([...Object.keys(outputs('full', host)).filter((k) => k !== 'changed'), 'fail_fast'].sort())
    for (const key of Object.keys(outputs('full', host))) expect(workflow, key).toContain(`      ${key}: \${{ steps.classify.outputs.${key} }}\n`)
  })

  // #2729, the owner's decision of 2026-12-10: a batch waits only for the checks its files can affect
  it('answers on a batch run the groups by the files, the changed files for the scenarios, and whether they narrow', () => {
    const at = (files: string[]) => outputs('batch', classify(files), files)
    // A host change: every group its files reach, and every scenario (the host reaches the screen)
    expect(at(['packages/agent-host/src/rpc.ts'])).toEqual({ quick: 'true', full: 'off', batch: 'true', bundle: 'true', host: 'true', host_tests: 'true', remote_node: 'true', code: 'true', changed: '["packages/agent-host/src/rpc.ts"]', e2e_affected: 'false' })
    // A tool's change reaches no screen file: the scenarios that import it, and no bundle, keeper or content verify
    expect(at(['tooling/os-tests.ts'])).toEqual({ quick: 'true', full: 'off', batch: 'true', bundle: 'false', host: 'false', host_tests: 'true', remote_node: 'false', code: 'true', changed: '["tooling/os-tests.ts"]', e2e_affected: 'true' })
    // The scenarios themselves are screen files (a host a scenario starts by its path is one no import reaches): every spec
    expect(at(['e2e/fixtures/theme.ts'])).toMatchObject({ code: 'true', changed: '["e2e/fixtures/theme.ts"]', e2e_affected: 'false' })
    // Documents are no group's, and no test's input
    expect(at(['docs/a.md', 'tooling/os-tests.ts'])).toMatchObject({ changed: '["tooling/os-tests.ts"]' })
    expect(at(['docs/a.md'])).toEqual({ quick: 'true', full: 'off', batch: 'true', bundle: 'false', host: 'false', host_tests: 'false', remote_node: 'false', code: 'false', changed: '[]', e2e_affected: 'true' })
    // A file that makes everything run: the whole lists and every scenario
    expect(at(['package.json', 'tooling/os-tests.ts'])).toMatchObject({ bundle: 'true', changed: '', e2e_affected: 'false' })
    // A list too long for an environment variable: every scenario
    const many = Array.from({ length: 2000 }, (_, i) => `tooling/t${i}.ts`)
    expect(JSON.stringify(many).length).toBeGreaterThan(CHANGED_MAX)
    expect(at(many)).toMatchObject({ changed: '', e2e_affected: 'false' })
    const few = many.slice(0, 10)
    expect(at(few)).toMatchObject({ changed: JSON.stringify(few), e2e_affected: 'true' })
  })

  it('runs everything when the changed files are not known', () => {
    expect(classify(null)).toEqual({ bundle: true, host: true, host_tests: true, remote_node: true, code: true })
  })

  /*
   * A repository with `main` and branches as GitHub's checkout would see them. `merge(b, into)` makes the merge commit
   * a pull request runs on: its first parent the base branch, its second the pull request's head.
   */
  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'cc-ci-changes-'))
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      writeFileSync(join(dir, file), text)
    }
    const commit = (files: Record<string, string>, message: string) => {
      for (const [f, t] of Object.entries(files)) write(f, t)
      git('add', '-A')
      git('commit', '-qm', message)
    }
    git('init', '-q', '-b', 'main')
    commit({ 'README.md': 'a', 'packages/agent-host/src/x.ts': 'x' }, 'root')
    const merge = (head: string, base: string) => {
      git('checkout', '-q', '--detach', base)
      git('merge', '-q', '--no-ff', '-m', `merge ${head}`, head)
    }
    return { dir, git, commit, merge, done: () => rmSync(dir, { recursive: true, force: true }) }
  }

  it('runs everything for a commit on main, and when main is not in the checkout', () => {
    const f = fixture()
    try {
      f.commit({ 'docs/a.md': 'b' }, 'docs on main')
      // A documents commit pushed to main still runs everything
      expect(changedFiles(f.dir, 'main')).toMatchObject({ files: null, onMain: true })
      expect(changedFiles(f.dir, 'origin/main').files).toBeNull()
      expect(changedFiles(f.dir, 'origin/main').onMain).toBeUndefined()
    } finally {
      f.done()
    }
  })

  it('judges a stacked pull request by the whole stack, not by its own layer', () => {
    const f = fixture()
    try {
      f.git('checkout', '-q', '-b', 'lower')
      f.commit({ 'packages/agent-host/src/x.ts': 'host change' }, 'lower: the host')
      f.git('checkout', '-q', '-b', 'upper')
      f.commit({ 'docs/upper.md': 'docs' }, 'upper: documents')
      // The upper pull request's run, based on the lower branch
      f.merge('upper', 'lower')
      const { files } = changedFiles(f.dir, 'main')
      expect(files!.sort()).toEqual(['docs/upper.md', 'packages/agent-host/src/x.ts'])
      expect(classify(files)).toEqual({ bundle: true, host: true, host_tests: true, remote_node: true, code: true })
      // Its own layer alone (the merge commit against its first parent) would have been documents only
      expect(f.git('diff', '--name-only', 'HEAD^1', 'HEAD')).toBe('docs/upper.md')
    } finally {
      f.done()
    }
  })

  // The script as the `changes` job runs it: what it writes to $GITHUB_OUTPUT, by event
  it('writes the quick tier for a pull request, nothing but changes for a draft, and the full tier for a manual run and main', () => {
    const f = fixture()
    const script = fileURLToPath(new URL('../.github/scripts/ci-changes.mjs', import.meta.url))
    const event = `${f.dir}-event.json`
    const answer = (everything = '', draft = false, tier = '') => {
      const out = `${f.dir}-github-output.txt`
      writeFileSync(out, '')
      writeFileSync(event, JSON.stringify({ pull_request: { draft } }))
      execFileSync(process.execPath, [script], { cwd: f.dir, env: { ...process.env, GITHUB_OUTPUT: out, GITHUB_EVENT_PATH: event, EVERYTHING: everything, DISPATCH_TIER: tier }, stdio: 'pipe' })
      return Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').map((l) => l.split('=')))
    }
    const none = { batch: 'off', changed: '', e2e_affected: 'off' }
    const off = { quick: 'true', full: 'off', bundle: 'off', host: 'off', host_tests: 'off', remote_node: 'off', code: 'off', ...none, fail_fast: 'false' }
    const all = { quick: 'true', full: 'true', bundle: 'true', host: 'true', host_tests: 'true', remote_node: 'true', code: 'true', ...none, fail_fast: 'false' }
    try {
      f.git('update-ref', 'refs/remotes/origin/main', 'main')
      f.git('checkout', '-q', '-b', 'docs')
      f.commit({ 'docs/a.md': 'docs' }, 'docs only')
      f.merge('docs', 'main')
      // A pull request's merge commit: the quick tier, whatever it changes
      expect(answer()).toEqual(off)
      // A draft's (a stack's lower, #1066): `changes` alone
      expect(answer('', true)).toEqual({ ...off, quick: 'off' })
      // A manual run on the same commit: everything, or what the files need when `everything` is unticked
      // (the only runs where a failed verify cancels the rest)
      expect(answer('true')).toEqual({ ...all, fail_fast: 'true' })
      expect(answer('false')).toEqual({ quick: 'true', full: 'true', bundle: 'false', host: 'false', host_tests: 'false', remote_node: 'false', code: 'false', ...none, fail_fast: 'true' })
      // The merge queue's batch (#2729): its files, though `everything` keeps its default
      f.git('checkout', '-q', 'docs')
      f.commit({ 'tooling/x.ts': 'export {}' }, 'a tool')
      f.merge('docs', 'main')
      const batch = { quick: 'true', full: 'off', batch: 'true', bundle: 'false', host: 'false', host_tests: 'true', remote_node: 'false', code: 'true', changed: '["tooling/x.ts"]', e2e_affected: 'true', fail_fast: 'true' }
      expect(answer('true', false, 'quick')).toEqual(batch)
      expect(answer('false', false, 'quick')).toEqual(batch)
      // A commit on main
      f.git('checkout', '-q', 'main')
      f.commit({ 'docs/b.md': 'docs' }, 'docs on main')
      f.git('update-ref', 'refs/remotes/origin/main', 'main')
      expect(answer()).toEqual(all)
    } finally {
      f.done()
      rmSync(`${f.dir}-github-output.txt`, { force: true })
      rmSync(`${f.dir}-event.json`, { force: true })
    }
  })

  it('sees a file moved into docs/ as a change to where it was', () => {
    const f = fixture()
    try {
      f.git('checkout', '-q', '-b', 'move')
      mkdirSync(join(f.dir, 'docs'))
      f.git('mv', 'packages/agent-host/src/x.ts', 'docs/x.md')
      f.git('commit', '-qm', 'move')
      f.merge('move', 'main')
      const { files } = changedFiles(f.dir, 'main')
      expect(files!.sort()).toEqual(['docs/x.md', 'packages/agent-host/src/x.ts'])
      expect(classify(files).host).toBe(true)
    } finally {
      f.done()
    }
  })
})

/*
 * Which changes reach the screen (#1538): every UI scenario and ux task runs for a merge queue batch holding one, and only
 * the specs that import a changed file for the others (#2729, `e2e_affected`). The one definition is `screenFiles` in
 * ci-changes.mjs, beside the mapping of files to jobs; `pnpm e2e --affected` asks it too (`--screen`).
 */
describe('which changes reach the screen (.github/scripts/ci-changes.mjs, #1538)', () => {
  const SCRIPT = fileURLToPath(new URL('../.github/scripts/ci-changes.mjs', import.meta.url))
  /** One of each kind of file the mapping tells apart: the window, the host and protocol, scenarios, tests, tools, build config, documents */
  const SAMPLES = {
    screen: [
      'packages/ui/src/App.tsx',
      'packages/ui/src/components/Button.css',
      'packages/platform/src/ports.ts',
      'packages/core/src/layout.ts',
      'apps/web/src/main.tsx',
      'packages/agent-host/src/sessions/x.ts',
      'packages/protocol/src/messages.ts',
      'packages/common/src/listeners.ts',
      'e2e/some.spec.ts',
      'e2e/fixtures/linked-hosts-ui-scenarios.ts',
      'e2e/ux/baseline.json',
      'apps/desktop/src/build-bar.tsx',
      'apps/desktop/src-tauri/tauri.conf.json',
      'apps/desktop/src-tauri/src/traffic_lights.rs',
      '.centralu/apps/project-board/ui/index.html',
      '.centralu/apps/project-board/runtime/mcp-app.js',
      'scripts/e2e-web-server.mjs',
      'package.json',
      'apps/desktop/package.json',
      'pnpm-lock.yaml',
      'packages/ui/tsconfig.json',
      '.github/workflows/build.yml',
      '.github/scripts/ci-changes.mjs',
      'vite.config.ts',
      'tooling/aliases.ts',
    ],
    quiet: [
      'docs/README.md',
      'README.md',
      'CONTRIBUTING.md',
      '.github/PULL_REQUEST_TEMPLATE.md',
      'packages/ui/src/App.test.tsx',
      'packages/agent-host/src/sessions/x.test.ts',
      'packages/protocol/src/messages.test.ts',
      'packages/common/src/listeners.test.ts',
      'packages/agent-host/src/fake-exe.test-helpers.ts',
      'tooling/project-board-queue.test.ts',
      'tooling/fixtures/node-floor.json',
      'vitest.config.ts',
      'apps/desktop/src-tauri/src/main.rs',
      'scripts/pre-pr.mjs',
      '.centralu/apps/project-board/queue.mjs',
      'packaging/remote-runtime.json',
    ],
  }

  it('says a change reaches the screen when it touches the window, the host or the protocol outside their tests, the scenarios, or the build', () => {
    for (const f of SAMPLES.screen) expect(screenChanged([f]), f).toBe(true)
    for (const f of SAMPLES.quiet) expect(screenChanged([f]), f).toBe(false)
    expect(screenFiles(['docs/a.md', 'packages/ui/src/App.tsx', 'tooling/x.test.ts'])).toEqual(['packages/ui/src/App.tsx'])
    // A file moved out of the window into docs/ is a change to where it was (the queue lists both names)
    expect(screenChanged(['docs/moved.md', 'packages/ui/src/old.tsx'])).toBe(true)
    // Nothing known: the heavy jobs, as a run that does not know its files runs everything
    expect(screenFiles(null)).toBeNull()
    expect(screenChanged(null)).toBe(true)
    expect(screenChanged([])).toBe(false)
  })

  // The two answers are one mapping: whatever reaches the screen is something the UI scenarios (the `code` group) run for,
  // and whatever only documents or the build's own tests change does not reach it. Over every pair and every generated list.
  it('is part of what the e2e jobs run for: a change that reaches the screen is always one the UI scenarios run for', () => {
    const all = [...SAMPLES.screen, ...SAMPLES.quiet]
    let seed = 7
    const next = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
    const lists: string[][] = all.map((f) => [f])
    for (const a of all) for (const b of all) lists.push([a, b])
    for (let i = 0; i < 400; i++) lists.push(all.filter(() => next() < 0.25))
    for (const files of lists) {
      const screen = screenChanged(files)
      const code = classify(files).code
      if (screen) expect(code, files.join(', ')).toBe(true)
      // Documents alone never reach it
      if (files.every((f) => SAMPLES.quiet.slice(0, 4).includes(f))) expect(screen, files.join(', ')).toBe(false)
      // It is a property of the files, and of nothing around them
      expect(screen).toBe(files.some((f) => screenChanged([f])))
    }
  })

  it('answers from a list of file names on stdin', () => {
    const ask = (files: unknown) => JSON.parse(execFileSync(process.execPath, [SCRIPT, '--screen'], { input: JSON.stringify(files), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }))
    expect(ask(['docs/a.md', 'packages/ui/src/App.tsx'])).toEqual({ screen: true, file: 'packages/ui/src/App.tsx', count: 2 })
    expect(ask(['docs/a.md', 'tooling/x.test.ts'])).toEqual({ screen: false, file: null, count: 2 })
    expect(() => ask({ not: 'a list' })).toThrow()
  })

  // #2794: the main guard blamed a window-only commit for a host test on Windows; it now asks which commits reach the failed jobs
  it("names each job's group as its `if:` asks it, and every other job runs for any change", () => {
    const jobs = (parseDocument(workflow).toJS() as { jobs: Record<string, { name: string; if?: string; strategy?: { matrix?: { target?: string[] } } }> }).jobs
    const seen = new Set<string>()
    for (const [id, job] of Object.entries(jobs)) {
      const asked = /needs\.changes\.outputs\.(bundle|host_tests|host|remote_node|code) == 'true'/.exec(job.if ?? '')?.[1] ?? null
      // A matrix job is named by its matrix: the targets (bundles), or the text before the matrix part
      const names = job.name === '${{ matrix.target }}' ? (jobs['bundle-skipped']?.strategy?.matrix?.target ?? []) : [job.name.replace(/\s*\$\{\{.*$/, '').replace(/\($/, '(x)')]
      for (const name of names) {
        // A stand-in (`*-skipped`) answers on the other side of the same group, under the same name
        if (id.endsWith('-skipped')) continue
        expect(jobGroup(name), `${id}: ${name}`).toBe(asked)
        if (asked) seen.add(name)
      }
    }
    // Every entry of the list names a job that is there
    for (const [key] of JOB_GROUPS) expect([...seen].some((n) => n === key || n.startsWith(`${key} `) || n.startsWith(`${key}(`)), key).toBe(true)
  })

  it('answers which commits reach the failed jobs, from their files on stdin (`--reach`)', () => {
    const ask = (input: unknown) => JSON.parse(execFileSync(process.execPath, [SCRIPT, '--reach'], { input: JSON.stringify(input), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }))
    const commits = [
      { sha: 'ui', files: ['packages/ui/src/App.tsx', 'e2e/inbox.spec.ts', 'docs/a.md'] },
      { sha: 'host', files: ['packages/agent-host/src/sessions/x.ts'] },
      { sha: 'docs', files: ['docs/a.md'] },
    ]
    expect(ask({ jobs: ['host tests, remote Node (windows-2022 2/3)'], commits })).toEqual({ groups: { 'host tests, remote Node (windows-2022 2/3)': 'remote_node' }, reach: { ui: false, host: true, docs: false } })
    // A job that runs for any change: every commit can reach it
    expect(ask({ jobs: ['verify (vitest 1/4)'], commits }).reach).toEqual({ ui: true, host: true, docs: true })
    expect(ask({ jobs: ['e2e (chromium 1/2)', 'keeper e2e'], commits }).reach).toEqual({ ui: true, host: true, docs: false })
    expect(reaches(['packages/ui/src/App.tsx'], ['host tests, remote Node (macos-15 1/2)'])).toBe(false)
    expect(() => ask({ jobs: 'verify' })).toThrow()
    // The main guard runs this one file alone, copied out of the red commit: it imports nothing of the repository's
    expect(readFileSync(SCRIPT, 'utf8')).not.toMatch(/^import .* from '\.{1,2}\//m)
  })

  it('is the only list of paths: the merge queue names none, and starts a batch with the input CI reads as a batch (#2729)', () => {
    for (const file of ['batch.mjs', 'queue-batch.mjs', 'queue.mjs', 'config.mjs', 'ci-tools.mjs', 'main-guard.mjs']) {
      const text = readFileSync(new URL(`../.centralu/apps/project-board/${file}`, import.meta.url), 'utf8')
      expect(text, file).not.toMatch(/packages\/(ui|platform|core|agent-host|protocol)\/|apps\/web\/|\be2e\//)
    }
    const project = JSON.parse(readFileSync(new URL('../.centralu/apps/project-board/project.json', import.meta.url), 'utf8'))
    expect(project.ci.landTier).toBe('quick')
    expect(project.ci.screen).toBeUndefined()
    // The main guard asks the script which commits reach a failed job, and keeps no paths of its own (#2794)
    expect(project.queue.guard.jobPaths).toBeUndefined()
    expect(project.queue.guard.reachScript).toBe('.github/scripts/ci-changes.mjs')
    expect(dispatchInputs({ tiers: true, landTier: project.ci.landTier })).toEqual({ tier: 'quick' })
    expect(tierOf({ files: ['packages/ui/src/App.tsx'], dispatch: true, dispatchTier: 'quick' }).tier).toBe('batch')
    expect(workflow).toContain('DISPATCH_TIER: ${{ inputs.tier }}')
  })
})

// What the import walks below read: the repository's tracked files, its workspace packages, and how a file names another
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean))
const posix = (p: string) => p.split(sep).join('/')
const norm = (p: string) => posix(join(p))
const CODE = /\.(m?[jt]sx?|cjs|html|css)$/
const SPEC = /\.spec\.[mc]?tsx?$/
const isDoc = (f: string) => f.endsWith('.md') || f.startsWith('docs/')
const isTest = (f: string) => /\.test\.(ts|tsx|mts|mjs)$/.test(f) || /\.test-helpers\.(ts|mts)$/.test(f) || f.startsWith('tooling/')
const packages = new Map<string, string>()
for (const f of tracked) {
  if (!/^(packages|apps)\/[^/]+\/package\.json$/.test(f)) continue
  const name = JSON.parse(readFileSync(join(ROOT, f), 'utf8')).name
  if (typeof name === 'string') packages.set(name, dirname(f))
}

/** The tracked file a path names, with the extensions a bundler or Node would try */
const resolveFile = (base: string): string | null => {
  const b = norm(base)
  const plain = b.replace(/\.[cm]?js$/, '')
  for (const c of [b, `${b}.ts`, `${b}.tsx`, `${b}.mts`, `${b}.mjs`, `${b}.js`, `${b}.json`, `${b}/index.ts`, `${b}/index.tsx`, `${plain}.ts`, `${plain}.tsx`, `${plain}.mts`]) if (tracked.has(c)) return c
  return null
}
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const SPEC_RE = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g
/** The tracked file an import specifier names: a relative path, or a workspace package and what follows its name */
const specFile = (file: string, spec: string): string | null => {
  if (spec.startsWith('.')) return resolveFile(join(dirname(file), spec))
  const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!
  const dir = packages.get(name)
  if (!dir) return null
  const sub = spec.slice(name.length)
  return (sub ? (resolveFile(join(dir, 'src', sub)) ?? resolveFile(join(dir, sub))) : null) ?? resolveFile(join(dir, 'src', 'index'))
}
const imports = (file: string, src: string): string[] =>
  [...src.matchAll(SPEC_RE)].map((m) => specFile(file, (m[1] ?? m[2] ?? m[3] ?? m[4]!).replace(/\?.*$/, ''))).filter((f): f is string => f !== null)
/** Paths a file names: `new URL('x', import.meta.url)`, `join/resolve('a', 'b')`, and (not in a spec, whose strings are mostly text) any string that is a path */
const named = (file: string, src: string): { files: string[]; dirs: string[] } => {
  const code = stripComments(src)
  const files: string[] = []
  const dirs: string[] = []
  const lookup = (rel: string) => {
    const clean = rel.replace(/[?#].*$/, '').replace(/^\.\//, '')
    if (!clean || clean.length > 200) return
    const isDir = clean.endsWith('/')
    const bases = [clean, join(dirname(file), clean)]
    for (let d = dirname(file), i = 0; i < 3 && d !== '.'; i++) bases.push(join((d = dirname(d)), clean))
    for (const b of bases) {
      const n = norm(b)
      const prefix = n.replace(/\/?$/, '/')
      if (isDir ? [...tracked].some((t) => t.startsWith(prefix)) : tracked.has(n)) {
        if (isDir) dirs.push(prefix)
        else files.push(n)
        return
      }
    }
  }
  for (const m of code.matchAll(/new URL\(\s*(['"`])([^'"`]+)\1\s*,\s*import\.meta\.url/g)) lookup(m[2]!)
  for (const m of code.matchAll(/(?:join|resolve)\(([^()]*)\)/g)) {
    const parts = [...m[1]!.matchAll(/(['"`])([^'"`]*)\1/g)].map((x) => x[2]!).filter(Boolean)
    if (parts.length > 1) lookup(parts.join('/').replace(/\/+/g, '/'))
  }
  if (!SPEC.test(file)) {
    for (const m of code.matchAll(/(['"`])((?:(?!\1)[^\\\n])*)\1/g)) {
      for (const part of m[2]!.split(/\s+/)) if (/[./]/.test(part) && part.length < 200) lookup(part)
    }
  }
  return { files, dirs }
}

/*
 * Coverage, not a subset (#2794): `remote_node` must name every file the host's tests on the remote's Node import or read, or a
 * batch would skip them for a change that breaks them, and the main guard would blame no commit for their failure. This walks
 * from what the job runs (the tests `REMOTE_NODE_TESTS` names, vitest.config.ts and the step's tooling/test-shards.ts): the
 * imports of every file it reaches, and the paths it builds from literals (`new URL('…', import.meta.url)`, `join`/`resolve` of
 * a folder it names and literals, `readFileSync('…')`, a one-line path helper called with a literal). A path it computes from a
 * folder outside the three host packages (the repository's root, most often) is one the walk cannot follow: the file is listed
 * in `COMPUTED` with what it reads that way, or the walk fails.
 */
describe("every file the host's tests on the remote's Node read is a change to them (#2794)", () => {
  const OWN = /^packages\/(agent-host|protocol|common)\//
  /** What the job's steps read besides what they run */
  const STEPS: Record<string, string> = { 'packaging/remote-runtime.json': 'the Node the job pins' }
  const CWD = 'the working folder of the processes it starts, which are named by their own paths'
  /** Files that compute paths from a folder outside the three packages: what they read that way, and why nothing else */
  const COMPUTED: Record<string, { why: string; reads?: string[] }> = {
    'tooling/test-shards.ts': { why: 'reads the times file and vitest.config.ts under the root', reads: ['tooling/test-durations.json'] },
    'vitest.config.ts': { why: "checks that each file `CC_TEST_FILES` lists is a file: the list is this job's own tests" },
    'tooling/aliases.ts': { why: 'maps package names to entry files: a test reads only what it imports, which the walk follows by package name' },
    'packages/agent-host/scripts/build-app-runtime.mjs': { why: "bundles the app runtime: under the root it reads what it imports (esbuild's inputs), the LICENSE it names, and its cache in node_modules" },
    'packages/agent-host/src/rpc/method-rights-doc.test.ts': {
      why: 'reads the host files `NAMED_IN_A_VARIABLE` names, each in the three packages',
    },
    'packages/agent-host/src/sessions/assistant-commands.test-helpers.ts': { why: 'the root is a path it masks in the output it compares' },
    'scripts/frames-canary.mts': { why: 'reads the adapters folder in the host and starts scripts/frames-record.mts, both named' },
    'packages/agent-host/src/dev-services/instance-lock.test.ts': { why: CWD },
    'packages/agent-host/src/dev-services/store-copy.test.ts': { why: CWD },
    'packages/agent-host/src/dev-services/store-durability.test.ts': { why: CWD },
    'packages/agent-host/src/dev-services/store-min-reader.test.ts': { why: CWD },
    'packages/agent-host/src/lifecycle/host-process.test-helpers.ts': { why: CWD },
    'packages/agent-host/src/lifecycle/host-process-resume.test.ts': { why: CWD },
    'packages/agent-host/src/lifecycle/host-process-start.test.ts': { why: CWD },
    'packages/agent-host/src/lifecycle/work-job.test.ts': { why: CWD },
    'packages/agent-host/src/tool-run.test.ts': { why: CWD },
    'tooling/launcher-install.test.ts': { why: CWD },
    'tooling/launcher-keys.test.ts': { why: CWD },
    'tooling/launcher-node-floor.test.ts': { why: CWD },
    'tooling/launcher-serve.test-helpers.ts': { why: CWD },
    'tooling/launcher-serve.test.ts': { why: CWD },
    'tooling/launcher-serve-detach.test.ts': { why: CWD },
    'tooling/launcher-serve-run.test.ts': { why: CWD },
  }
  /** A path in the repository, a folder without its last `/` */
  const place = (p: string) => norm(p).replace(/(.)\/$/, '$1')
  const outside = (at: string) => !tracked.has(at) && (at === '.' || at.startsWith('..') || !OWN.test(`${at}/`))
  const LIT = /^\s*(['"`])([^'"`$]*)\1\s*$/
  const lit = (arg: string) => LIT.exec(arg)?.[2]
  /** The folders (or files) each reached file names as a base, by name: its own folder, the working folder, its consts, what it imports */
  const bases = new Map<string, Map<string, string>>()
  function basesOf(file: string, code: string): Map<string, string> {
    const own = new Map([['import.meta.dirname', dirname(file)], ['__dirname', dirname(file)], ['process.cwd()', '.']])
    for (const m of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      const theirs = bases.get(specFile(file, m[2]!) ?? '')
      for (const [name = '', as = name] of m[1]!.split(',').map((x) => x.trim().split(/\s+as\s+/))) if (theirs?.has(name)) own.set(as, theirs.get(name)!)
    }
    for (const m of code.matchAll(/(?:const|let)\s+(\w+)\s*=\s*([^\n]+)/g)) {
      const e = m[2]!.trim()
      const url = /^(?:fileURLToPath\(|[\w.]*fromFileUrl\()?new URL\(\s*(['"`])([^'"`$]*)\1\s*,\s*import\.meta\.url\s*\)/.exec(e)
      const call = /^(?:[\w.]*\.)?(?:resolve|join)\(\s*([\w.]+(?:\(\))?)\s*,([^()]*)\)$/.exec(e)
      const parts = call?.[2]!.split(',').map(lit)
      if (url) own.set(m[1]!, place(join(dirname(file), url[2]!)))
      else if (/^dirname\(fileURLToPath\(import\.meta\.url\)\)/.test(e)) own.set(m[1]!, dirname(file))
      else if (call && own.has(call[1]!) && parts!.every((p) => p !== undefined)) own.set(m[1]!, place(join(own.get(call[1]!)!, ...parts)))
    }
    bases.set(file, own)
    return own
  }
  /** The files `file` reads by a path built from literals, and each path it computes from a folder outside the three packages */
  function reads(file: string, src: string): { files: string[]; computed: string[] } {
    let code = stripComments(src)
    const files: string[] = []
    const computed: string[] = []
    const at = (p: string) => tracked.has(place(p)) && files.push(place(p))
    const own = basesOf(file, code)
    for (const [name, d] of own) {
      at(d)
      if (outside(d) && !['import.meta.dirname', '__dirname', 'process.cwd()'].includes(name)) computed.push(`${name} = ${d}`)
    }
    // A one-line helper `(p) => …new URL(`<prefix>${p}`, import.meta.url)…`: a call with a literal is a path under <prefix>
    const helpers = [...code.matchAll(/const\s+(\w+)\s*=\s*\((\w+)(?::\s*string)?\)(?::\s*\w+)?\s*=>[^\n]*?new URL\(\s*(?:`([^`$]*)\$\{\2\}`|\2)\s*,\s*import\.meta\.url/g)]
    for (const [def, name, , prefix = ''] of helpers) {
      code = code.replace(def, '')
      for (const m of code.matchAll(new RegExp(`\\b${name}\\(\\s*([^()]*?)\\s*\\)`, 'g'))) {
        const l = lit(m[1]!)
        if (l !== undefined) at(join(dirname(file), prefix + l))
        else if (outside(place(join(dirname(file), prefix.replace(/[^/]*$/, ''))))) computed.push(m[0])
      }
    }
    for (const m of code.matchAll(/new URL\(\s*([^,()]*?)\s*,\s*import\.meta\.url\s*\)/g)) {
      const l = lit(m[1]!)
      if (l !== undefined) at(join(dirname(file), l))
      else if (outside(place(join(dirname(file), (/^`([^`$]*)/.exec(m[1]!)?.[1] ?? '').replace(/[^/]*$/, ''))))) computed.push(m[0])
    }
    for (const m of code.matchAll(/\b(?:resolve|join)\(\s*([\w.]+(?:\(\))?|(['"`])[^'"`$]*\2)\s*(?:,([^()]*))?\)/g)) {
      const first = lit(m[1]!)
      const base = first !== undefined ? '.' : own.get(m[1]!)
      const parts = [...(first !== undefined ? [first] : []), ...(m[3] ? m[3].split(',').map(lit) : [])]
      if (base === undefined) continue
      if (parts.every((p) => p !== undefined)) at(join(base, ...parts))
      else if (first === undefined && outside(base)) computed.push(m[0])
    }
    for (const m of code.matchAll(/\b(?:readFileSync|existsSync|readdirSync|readFile)\(\s*(['"`])([^'"`$]+)\1/g)) at(m[2]!)
    return { files, computed }
  }

  const roots = [...tracked].filter((f) => (REMOTE_NODE_TESTS.some((p) => f.startsWith(p)) && /\.test\.(ts|tsx|mts|mjs)$/.test(f)) || f === 'vitest.config.ts' || f === 'tooling/test-shards.ts')
  const reached = new Map<string, string>(Object.entries(STEPS))
  const computed = new Map<string, string[]>()
  // Depth first, so that a base a file imports is known before the file
  const visit = (f: string, why: string) => {
    if (reached.has(f)) return
    reached.set(f, why)
    if (!CODE.test(f)) return
    const src = readFileSync(join(ROOT, f), 'utf8')
    for (const i of imports(f, src)) visit(i, `imported by ${f}`)
    const r = reads(f, src)
    for (const x of r.files) visit(x, `read by ${f}`)
    if (r.computed.length > 0) computed.set(f, [...new Set(r.computed)])
    for (const x of COMPUTED[f]?.reads ?? []) visit(x, `read by ${f}: ${COMPUTED[f]!.why}`)
  }
  for (const r of roots) visit(r, 'what the job runs')

  it('finds what is known to be read, so a walk that finds nothing cannot pass for coverage', () => {
    for (const f of ['packages/agent-host/src/rpc.ts', 'docs/generated/routes.md', 'docs/generated/schema.md', 'tooling/fixtures/node-floor.json', 'packaging/npm/centralu/bin/serve.mjs', 'tooling/vitest-stall-setup.ts', 'tooling/test-durations.json']) {
      expect(reached.has(f), f).toBe(true)
    }
    expect(reached.size).toBeGreaterThan(1000)
    // What the job's step runs reads no lint rule or guard list, so a change to one cannot fail it
    for (const f of ['tooling/os-tests.ts', 'tooling/guard-exceptions.js', 'tooling/lint-allowlist.js']) expect(reached.get(f), f).toBeUndefined()
  })

  it('names every file it reaches as a change to the job, and no more than it reaches', () => {
    const missed = [...reached.keys()].filter((f) => !classify([f]).remote_node).map((f) => `${f} (${reached.get(f)})`)
    expect(missed).toEqual([])
    // Beyond the three packages, the tests the job names and what runs everything (a bundle's input too), each file the list names
    // is one the walk reaches: none is kept for nothing
    const extra = [...tracked].filter((f) => !OWN.test(f) && !REMOTE_NODE_TESTS.some((p) => f.startsWith(p)) && classify([f]).remote_node && !classify([f]).bundle && !reached.has(f))
    expect(extra).toEqual([])
  })

  it('follows every path built from a folder outside the three packages, or lists the file that builds it', () => {
    expect(Object.fromEntries([...computed].map(([f, how]) => [f, COMPUTED[f] ? 'listed' : how.join('; ')]))).toEqual(Object.fromEntries(Object.keys(COMPUTED).map((f) => [f, 'listed'])))
  })
})

/*
 * Coverage, not a subset (the review of #1563): `screenFiles` must name every file the UI scenarios render, run or read,
 * and that is a fact about `e2e/` and `apps/web`, so it is found there. This walks them: the imports of every file (a
 * relative path, a workspace package, `new URL(..., import.meta.url)`, `import()`), what a `join`/`resolve` call or a
 * fixture's string names as a path that exists, and the app folders a fixture serves (`new URL('<dir>/', ...)` with the
 * files other fixtures read from an app folder). A file it reaches that is neither a document nor a test and that
 * `screenFiles` leaves out is a change that would land from the fast tier with no scenario run on it.
 */
describe('every file the UI scenarios render or read reaches the screen (#1538)', () => {
  /**
   * Code a run loads only to say something after it, whose answer reaches no page: the walk stops at it. The local report
   * (e2e/flaky-report.ts) asks the board's known-failures reader which failures #368 lists, and prints the answer.
   */
  const AFTER_THE_RUN = new Set(['.centralu/apps/project-board/known-failures.mjs'])

  /** Every file reached from `e2e/`, `apps/web` and the dev server script, with how */
  function reach(): Map<string, string> {
    const seen = new Map<string, string>()
    const queue: string[] = []
    const add = (f: string, why: string) => {
      if (!seen.has(f)) {
        seen.set(f, why)
        queue.push(f)
      }
    }
    const roots = [...tracked].filter((f) => (f.startsWith('e2e/') || f.startsWith('apps/web/') || f === 'scripts/e2e-web-server.mjs') && CODE.test(f))
    for (const r of roots) add(r, 'a root')
    const rootSet = new Set(roots)
    // App folders a fixture serves, and the relative files any fixture reads from an app folder
    const dirs = new Set<string>()
    const rels = new Set<string>()
    while (queue.length > 0) {
      const f = queue.shift()!
      if (!CODE.test(f) || AFTER_THE_RUN.has(f)) continue
      const src = readFileSync(join(ROOT, f), 'utf8')
      for (const i of imports(f, src)) add(i, `imported by ${f}`)
      if (rootSet.has(f)) {
        const n = named(f, src)
        for (const x of n.files) add(x, `named in ${f}`)
        for (const d of n.dirs) dirs.add(d)
        for (const m of stripComments(src).matchAll(/new URL\(\s*(['"`])([\w.-]+(?:\/[\w.-]+)+\.\w+)\1\s*,/g)) rels.add(m[2]!)
      }
    }
    for (const d of dirs) for (const r of rels) if (tracked.has(d + r)) add(d + r, `read from ${d} by a fixture`)
    return seen
  }
  const reached = reach()

  it('finds what is known to be read, so a walk that finds nothing cannot pass for coverage', () => {
    for (const f of [
      'apps/desktop/src/build-bar.tsx',
      'apps/desktop/src/quit-dialog.tsx',
      'apps/desktop/src/harness/relaunch.ts',
      'apps/desktop/src-tauri/tauri.conf.json',
      'apps/desktop/src-tauri/src/traffic_lights.rs',
      '.centralu/apps/project-board/ui/index.html',
      '.centralu/apps/project-board/runtime/mcp-app.js',
      'packages/agent-host/app-template/ui/index.html',
      'packages/agent-host/src/links/scripted-agent.test-helpers.ts',
      'scripts/e2e-web-server.mjs',
      'packages/ui/src/index.ts',
    ]) {
      expect(reached.has(f), f).toBe(true)
    }
    expect(reached.size).toBeGreaterThan(500)
  })

  /** What `from` import at any depth, themselves included */
  const importClosure = (from: string[]): Set<string> => {
    const seen = new Set<string>()
    const queue = [...from]
    for (let f = queue.shift(); f !== undefined; f = queue.shift()) {
      if (seen.has(f) || !CODE.test(f)) continue
      seen.add(f)
      queue.push(...imports(f, readFileSync(join(ROOT, f), 'utf8')))
    }
    return seen
  }

  // #2740 review: a batch's import walk (`pnpm e2e --affected`, specsReaching) sees a test helper or tool only through a
  // spec's imports. One the scenarios reach otherwise (in what a fixture starts by its path, e2e/fixtures/linked-host-main.ts,
  // or what Vite's config loads) is a screen file, or a change to it alone would run no spec
  it('names every file it reaches, except documents and the tests a spec imports, as a change to the screen', () => {
    // Strings a fixture shows as data (a command line in heavy-store.ts) and never reads: the only other reached files left out
    const TEXT_ONLY = new Set(['apps/desktop/src-tauri/Cargo.toml'])
    const bySpecs = importClosure([...tracked].filter((f) => f.startsWith('e2e/') && SPEC.test(f)))
    // The code a fixture names by its path, which it starts as a process of its own (`node --import tsx <path>`)
    const fixtures = [...tracked].filter((f) => f.startsWith('e2e/') && !SPEC.test(f) && CODE.test(f))
    const started = importClosure(fixtures.flatMap((f) => named(f, readFileSync(join(ROOT, f), 'utf8')).files.filter((x) => CODE.test(x) && x !== f)))
    expect(started.has('e2e/fixtures/linked-host-main.ts'), 'the walk sees the host a fixture starts by its path').toBe(true)
    const walked = (f: string) => bySpecs.has(f) && !started.has(f)
    const files = [...reached.keys()].filter((f) => !isDoc(f) && !(isTest(f) && walked(f)) && !/\.test\.(ts|tsx|mts|mjs)$/.test(f) && !TEXT_ONLY.has(f) && !AFTER_THE_RUN.has(f))
    const hit = new Set(screenFiles(files) as string[])
    const missed = files.filter((f) => !hit.has(f)).map((f) => `${f} (${reached.get(f)})`)
    expect(missed).toEqual([])
  })

  /*
   * The limit of a static walk (the re-check of #1563): a path built at run time (`join(ROOT, 'scripts', n + '.mjs')`, a
   * template string, `import(`…${n}`)`) names no file the walk can see. So a computed path in what the scenarios run is
   * refused here unless it is listed with why it points nowhere in the repository; a new one is a decision to make (name
   * the file literally, or add the folder to `screenFiles` and list it here).
   */
  it('has no path built at run time in the scenarios that points into the repository, except the ones listed', () => {
    const roots = [...tracked].filter((f) => (f.startsWith('e2e/') || f.startsWith('apps/web/') || f === 'scripts/e2e-web-server.mjs') && /\.(m?[jt]sx?|cjs)$/.test(f))
    const PATTERNS = [
      /import\(\s*(?!['"][^'"`$]*['"]\s*\))[^)]*\)/g,
      /new URL\(\s*(?:`[^`]*\$\{[^`]*`|[A-Za-z_][\w.]*\s*\+|[A-Za-z_][\w.]*\s*,\s*import\.meta\.url)/g,
      /\b(?:join|resolve|readFileSync|readFile|readdirSync|existsSync|statSync|copyFileSync|cpSync|require)\(([^()]*(?:`[^`]*\$\{[^`]*`|['"]\s*\+|\+\s*['"])[^()]*)\)/g,
    ]
    // file, the start of the call, and why it does not point at a file of the repository
    const LISTED: [string, string, string][] = [
      ['apps/web/vite.config.ts', 'new URL(p, import.meta.url', 'the helper r(): every call passes a literal path into packages/, all of it screen'],
      ['e2e/flaky-report.ts', 'import(pathToFileURL(module)', "the board app's known-failures.mjs, which a local run's report asks about its failures after the run: nothing on screen"],
      ['e2e/fixtures/agent-fence.ts', 'join(bin, `${name}.cmd`)', 'a stub it writes in a temporary folder'],
      ['e2e/fixtures/heavy-store.ts', 'join(dir, `${ts}-${images}.png`)', 'a file the fixture writes in a temporary folder'],
      ['e2e/fixtures/linked-hosts.ts', 'join(dir, `${name}-project`)', 'a folder under a temporary one'],
      ['e2e/fixtures/public-apps.ts', 'join(CACHE_DIR, `${app.pkg.replace(', 'the cache of downloaded packages, outside the repository'],
      ['e2e/perf-memory.mts', "resolve(dir, '.' + path)", 'serves a request path from the built bundle folder it was given'],
      ['e2e/perf-memory.mts', 'join(snapshots, `${engine}-${name}.heapsnapshot`)', 'the heap snapshots it writes into the folder --heap-snapshots names'],
      ['e2e/style-snapshot.spec.ts', 'join(OUT!, THEME ?', 'where it writes its pictures'],
      ['e2e/style-snapshot.spec.ts', 'join(dir, `${scene}.json`)', 'where it writes and reads its pictures'],
      ['e2e/style-snapshot.spec.ts', 'join(dir, `${scene}.png`)', 'where it writes and reads its pictures'],
      ['e2e/style-snapshot.spec.ts', 'join(dir, `${scene}.png.sha256`)', 'where it writes and reads its pictures'],
    ]
    const hits: [string, string][] = []
    for (const f of roots) {
      const src = stripComments(readFileSync(join(ROOT, f), 'utf8'))
      for (const re of PATTERNS) for (const m of src.matchAll(re)) hits.push([f, m[0].replace(/\s+/g, ' ')])
    }
    expect(hits.length, 'the patterns find the listed calls, so they are not blind').toBeGreaterThanOrEqual(LISTED.length)
    const unlisted = hits.filter(([f, text]) => !LISTED.some(([lf, start]) => lf === f && text.startsWith(start))).map(([f, text]) => `${f}: ${text}`)
    expect(unlisted).toEqual([])
    for (const [f, start] of LISTED) expect(hits.some(([hf, text]) => hf === f && text.startsWith(start)), `${f}: ${start} is still there (remove the entry when the call goes)`).toBe(true)
  })

  // #2740 review: the runner picks a batch's specs, so a change to it alone runs every spec, never none
  it('counts the scenarios\' runner and everything it imports as a change to the screen', () => {
    const script = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts.e2e as string
    const runner = script.split(' ').find((w) => w.endsWith('.ts'))!
    expect(runner).toBe('tooling/with-e2e-lock.ts')
    const files = [...importClosure([runner])].filter((f) => !f.startsWith('packages/') && !f.startsWith('node_modules/'))
    expect(files).toContain('tooling/e2e-affected.ts')
    expect(files.filter((f) => !screenChanged([f]))).toEqual([])
    expect(outputs('batch', classify(['tooling/e2e-affected.ts']), ['tooling/e2e-affected.ts'])).toMatchObject({ code: 'true', e2e_affected: 'false' })
    expect(outputs('batch', classify(['.github/scripts/e2e-shard.sh']), ['.github/scripts/e2e-shard.sh'])).toMatchObject({ code: 'true', e2e_affected: 'false' })
  })

  it('counts what .centralu/tiers.json calls the e2e harness: its paths are changes to the screen', () => {
    const rule = JSON.parse(readFileSync(new URL('../.centralu/tiers.json', import.meta.url), 'utf8')).rules.find((r: { id: string }) => r.id === 'e2e-harness')
    expect(rule, 'tiers.json has an e2e-harness rule').toBeDefined()
    for (const p of rule.paths as string[]) {
      const sample = p.endsWith('/**') ? `${p.slice(0, -3)}/playwright.config.ts` : p
      expect(sample.includes('*'), sample).toBe(false)
      expect(screenChanged([sample]), p).toBe(true)
    }
  })
})

type Step = { name?: string; uses?: string; run?: string; if?: string; id?: string; with?: Record<string, string>; env?: Record<string, string>; 'timeout-minutes'?: number; 'continue-on-error'?: boolean }
type WorkflowJob = { steps: Step[]; 'timeout-minutes'?: number; strategy?: { matrix: Record<string, unknown> }; name?: string }
const fullWorkflow = parseDocument(readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')).toJS() as { jobs: Record<string, WorkflowJob> }

// 2026-11-05: `keeper e2e (linux)` sat in a bare `sudo apt-get update && apt-get install` until its 20-minute limit, on main and in a merge
// batch (runs 42041432265, 42053421100). The Playwright jobs had a cache, limits and a retry since #1503 and #1601; the other two Linux jobs did not.
describe('every Linux job that installs system packages does it through the apt-packages action (#1603)', () => {
  const installers = ['bundle', 'keeper-linux']
  const installStep = (id: string) => fullWorkflow.jobs[id]!.steps.find((s) => s.name === 'Install Linux system dependencies')!

  it('has no bare apt-get in a workflow step: the keeper job and the Linux bundle go through the action, each step limited', () => {
    expect(workflow).not.toMatch(/apt-get (?:update|install)/)
    for (const id of installers) {
      const step = installStep(id)
      expect(step.uses, id).toBe('./.github/actions/apt-packages')
      // The step's own limit, well under the job's, so a stuck mirror fails the step and not the job
      expect(step['timeout-minutes'], id).toBeGreaterThan(0)
      expect(step['timeout-minutes'], id).toBeLessThanOrEqual(10)
      expect(step['timeout-minutes']!, id).toBeLessThan(fullWorkflow.jobs[id]!['timeout-minutes']! / 2)
      expect(step.with!.key, id).toMatch(/^[\w-]+$/)
      // What Tauri links the window against
      expect(step.with!.packages, id).toMatch(/^libwebkit2gtk-4\.1-dev build-essential /)
      expect(step.with!.packages, id).toContain('libayatana-appindicator3-dev')
    }
    // The bundle job is Linux, macOS and Windows: only Linux installs. The AppImage tooling's packages are its alone.
    expect(installStep('bundle').if).toBe("runner.os == 'Linux'")
    expect(installStep('bundle').with!.packages).toContain('patchelf')
    // The two lists have each their own cache
    expect(new Set(installers.map((id) => installStep(id).with!.key)).size).toBe(2)
  })

  it("the release's Linux platforms install the same packages the same way, not with a bare apt-get (review of #2017)", () => {
    const releaseText = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8')
    expect(releaseText).not.toMatch(/apt-get (?:update|install)/)
    const release = parseDocument(releaseText).toJS() as { jobs: Record<string, { steps: Step[] }> }
    const step = release.jobs.platform!.steps.find((s) => s.name === 'Install Linux system dependencies')!
    expect(step.uses).toBe('./.github/actions/apt-packages')
    expect(step.if).toBe("runner.os == 'Linux'")
    expect(step['timeout-minutes']).toBeGreaterThan(0)
    expect(step['timeout-minutes']).toBeLessThanOrEqual(10)
    // One list for the CI bundle and the release: they build the same app, and one cache key per list serves both
    expect(step.with!.packages).toBe(installStep('bundle').with!.packages)
    expect(step.with!.key).toBe(installStep('bundle').with!.key)
  })

  it("reads as setup to the merge queue: an install step that fails or runs out of time is the runner's, not the commit's", () => {
    for (const id of installers) expect(installStep(id).name).toMatch(/^Install .*\bsystem dependencies\b/)
    const step = 'Install Linux system dependencies'
    const job = (notes: string[], conclusion: string) => ({ id: 1, name: 'keeper e2e (linux)', conclusion, steps: [{ name: 'Set up job', conclusion: 'success' }, { name: step, conclusion }], notes })
    // The step's own limit
    expect(failureOf(job([`The action '${step}' has timed out after 9m0s.`], 'failure'))).toMatchObject({ real: false, cause: 'timeout', inSetup: true, step })
    // Both tries failing
    expect(failureOf(job([], 'failure'))).toMatchObject({ real: false, cause: 'setup', step })
    // The job's own limit, as GitHub worded it on run 42041432265
    expect(failureOf(job(['The job has exceeded the maximum execution time of 20m0s', 'The operation was canceled.'], 'cancelled'))).toMatchObject({ real: false, cause: 'timeout', inSetup: true, step })
  })

  describe('the action', () => {
    const action = parseDocument(readFileSync(new URL('../.github/actions/apt-packages/action.yml', import.meta.url), 'utf8')).toJS() as { inputs: Record<string, unknown>; runs: { using: string; steps: Step[] } }

    it('restores the cache, installs, then saves it right after a successful install, by one exact key', () => {
      expect(action.runs.using).toBe('composite')
      expect(Object.keys(action.inputs).sort()).toEqual(['key', 'packages'])
      expect(action.runs.steps.map((s) => s.name ?? s.uses)).toEqual([
        'Read the runner image and the package list',
        'Restore the apt packages of an earlier run',
        'Put the apt packages where apt looks',
        'Install the packages',
        'Keep the apt packages this run downloaded',
        expect.stringMatching(/^actions\/cache\/save@/),
      ])
      const [image, restore, , install, kept, save] = action.runs.steps as [Step, Step, Step, Step, Step, Step]
      expect(restore.uses).toMatch(/^actions\/cache\/restore@[0-9a-f]{40}/)
      // Found by one exact key, never by a prefix: another image's packages are not wanted. Saved under that same key.
      expect(restore.with!.key).toContain('${{ steps.image.outputs.name }}')
      expect(restore.with!.key).toContain('${{ inputs.key }}')
      // And by the list, so a changed list is a cold cache once and not the old .deb files for ever (review of #2017)
      expect(restore.with!.key).toContain('${{ steps.image.outputs.list }}')
      expect(save.with!.key).toBe(restore.with!.key)
      expect(restore.with).not.toHaveProperty('restore-keys')
      // The runner's OS, version and architecture: the linux-x64 and linux-arm64 bundles cannot share .deb files
      expect(image.run).toContain('${ImageOS')
      expect(image.run).toContain('${ImageVersion')
      expect(image.run).toContain('${RUNNER_ARCH')
      // A hit is not saved again, and an empty folder is not saved (a hit that restores nothing)
      expect(kept.if).toBe("steps.debs.outputs.cache-hit != 'true'")
      expect(save.if).toBe("steps.debs.outputs.cache-hit != 'true' && steps.kept.outputs.count != '0'")
      // The install is the retrying script, with the list as words
      expect(install.run).toContain('scripts/apt-install.sh')
      expect(install.env!.PACKAGES).toBe('${{ inputs.packages }}')
    })

    // The step's own script, run as the runner runs it (bash): the key a list gets. Git's bash on Windows has sha256sum too.
    const listKey = (packages: string): string => {
      const image = action.runs.steps[0]!
      const dir = mkdtempSync(join(tmpdir(), 'apt-key-'))
      try {
        const out = join(dir, 'out').replace(/\\/g, '/')
        writeFileSync(out, '')
        execFileSync('bash', ['-c', image.run!], { env: { ...process.env, PACKAGES: packages, GITHUB_OUTPUT: out, ImageOS: 'ubuntu24', ImageVersion: '1', RUNNER_ARCH: 'X64' } })
        const line = readFileSync(out, 'utf8').split('\n').find((l) => l.startsWith('list='))
        return line ?? ''
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }

    it('keys the cache by the package list: a changed list is a new key, a reordered or reflowed one is not', () => {
      const a = listKey('libfoo-dev build-essential curl')
      expect(a).toMatch(/^list=[0-9a-f]{16}$/)
      // The same words in another order, or folded over lines as the `>-` list in build.yml is
      expect(listKey('curl   libfoo-dev\nbuild-essential')).toBe(a)
      // One package more, or one less, or another
      expect(listKey('libfoo-dev build-essential curl wget')).not.toBe(a)
      expect(listKey('libfoo-dev build-essential')).not.toBe(a)
      expect(listKey('libfoo-dev build-essential file')).not.toBe(a)
    })

    it("carries no limit or continue-on-error of its own: the caller's step has the limit, and each try of the script", () => {
      for (const s of action.runs.steps) {
        expect(s, s.name).not.toHaveProperty('timeout-minutes')
        expect(s, s.name).not.toHaveProperty('continue-on-error')
      }
    })
  })
})

// 2026-11-05: `host tests, remote Node (windows-2022)` ran 18+ minutes of its 20, and was cancelled at the limit in 18 of the 34 runs of main
// from 2026-11-04 02:31 to 2026-11-05 14:19 (13.2 to 18.6 minutes of tests in the others). Shards balanced by each file's time:
// two, and three since #2697, when the two were the last job of the run.
describe('the host tests on the remote Node, on Windows, run in shards (2026-11-06)', () => {
  const remote = fullWorkflow.jobs['host-tests-remote-node']!
  const rows = (remote.strategy!.matrix.include as { label: string; runner: string; shard: number; shards: number }[]) ?? []

  it('runs Linux whole and Windows in three shares, each named as the board reads a check', () => {
    expect(rows.map((r) => [r.label, r.runner, r.shard, r.shards])).toEqual([
      ['ubuntu-24.04', 'ubuntu-24.04', 1, 1],
      ['windows-2022 1/3', 'windows-2022', 1, 3],
      ['windows-2022 2/3', 'windows-2022', 2, 3],
      ['windows-2022 3/3', 'windows-2022', 3, 3],
    ])
    expect(remote.name).toBe('host tests, remote Node (${{ matrix.label }})')
    // A run the file filter skips reports the same names, or its checks would be missing from the required set
    const skipped = fullWorkflow.jobs['host-tests-remote-node-skipped']!
    expect(skipped.name).toBe(remote.name)
    expect(skipped.strategy!.matrix.label).toEqual(rows.map((r) => r.label))
    const names = (workflowCheckNames(readFileSync(new URL('../.github/workflows/build.yml', import.meta.url), 'utf8')).names as string[]).filter((n) => n.startsWith('host tests, remote Node'))
    expect([...new Set(names)].sort()).toEqual(['host tests, remote Node (ubuntu-24.04)', 'host tests, remote Node (windows-2022 1/3)', 'host tests, remote Node (windows-2022 2/3)', 'host tests, remote Node (windows-2022 3/3)'])
  })

  it("picks a shard's tests with test-shards.ts, and runs the whole set when not sharded", () => {
    const pick = remote.steps.find((s) => s.name === "Pick this shard's tests")!
    expect(pick.if).toBe('matrix.shards > 1')
    expect(pick.run).toBe('pnpm exec tsx tooling/test-shards.ts --remote-node --shard ${{ matrix.shard }}/${{ matrix.shards }} --out "$RUNNER_TEMP/remote-node-tests.txt"')
    const tests = remote.steps.find((s) => s.name === 'pnpm test (host, protocol, launcher)')!
    expect(tests.env!.CC_TEST_FILES).toBe("${{ matrix.shards > 1 && format('{0}/remote-node-tests.txt', runner.temp) || '' }}")
    // The paths vitest filters by are the ones test-shards.ts lists for a shard: the two cannot drift apart
    expect(tests.run!.replace(/^pnpm exec vitest run /, '').split(' --reporter')[0]!.split(' ')).toEqual([...REMOTE_NODE_TESTS])
    expect(remote.steps.indexOf(pick)).toBeLessThan(remote.steps.indexOf(tests))
    expect(remote['timeout-minutes']).toBe(20)
  })

  // review of #2017: tooling/test-durations.json was fed by the unit shards alone and lacked 94 of 525 of this job's files, so its two
  // shards took 6.0 and 9.1 minutes. The job's own shards keep their times now, and the weekly refresh reads them.
  it("keeps the Windows shards' own file times, which the weekly refresh reads beside the unit shards'", () => {
    const tests = remote.steps.find((s) => s.name === 'pnpm test (host, protocol, launcher)')!
    expect(tests.run).toContain('--reporter=default --reporter=json --outputFile.json="$RUNNER_TEMP/vitest-times.json"')
    const keep = remote.steps.find((s) => s.name === 'Upload the test times')!
    expect(remote.steps.indexOf(keep)).toBeGreaterThan(remote.steps.indexOf(tests))
    // Even when a test failed; only the rows that run on Windows (the Linux row's times are not the Windows runner's)
    expect(keep.if).toBe('${{ !cancelled() && matrix.shards > 1 }}')
    expect(keep.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}/)
    expect(keep.with).toMatchObject({ name: 'windows-test-times-remote-node-${{ matrix.shard }}', path: '${{ runner.temp }}/vitest-times.json' })
    // The weekly job downloads them, without needing them (a run from before had none), and hands every report to the refresh
    const weekly = parseDocument(readFileSync(new URL('../.github/workflows/test-durations.yml', import.meta.url), 'utf8')).toJS() as { jobs: Record<string, { steps: { name?: string; run?: string; env?: Record<string, string> }[] }> }
    const run = weekly.jobs.refresh!.steps.map((s) => s.run ?? '').join('\n')
    // Every Windows row's report, by the matrix's own shard numbers
    const listed = weekly.jobs.refresh!.steps.flatMap((s) => (s.env?.REMOTE_NODE_SHARDS === undefined ? [] : [String(s.env.REMOTE_NODE_SHARDS)]))
    expect(listed).toEqual([rows.filter((r) => r.shards > 1).map((r) => r.shard).join(' ')])
    expect(run).toContain('for shard in $REMOTE_NODE_SHARDS; do')
    expect(run).toContain('windows-test-times-remote-node-$shard')
    expect(run).toMatch(/windows-test-times-remote-node-\$shard" -D [^\n]*\|\| echo "::notice::/)
    expect(run).toContain('"$RUNNER_TEMP"/times/remote-node-*')
    expect(run).toContain('*/remote-node-*) os=windows')
    expect(run).toContain('--refresh-durations "${reports[@]}"')
  })

  it("times the files of both jobs in the one durations file: the unit shards' tests and the remote Node's, once each", () => {
    const all = ['packages/agent-host/src/a.test.ts', 'packages/core/src/b.test.ts', 'packages/ui/src/c.test.tsx', 'tooling/launcher-serve.test.ts', 'tooling/os-layer.test.ts']
    // The unit shards run a and the OS-touching tooling test; the remote Node's job runs a and the launcher's
    expect(timedTests(['packages/agent-host/src/a.test.ts', 'tooling/os-layer.test.ts'], all)).toEqual(['packages/agent-host/src/a.test.ts', 'tooling/launcher-serve.test.ts', 'tooling/os-layer.test.ts'])
  })

  it('splits the set into disjoint halves that are together every test of it, by measured time', () => {
    const all = ['packages/agent-host/src/a.test.ts', 'packages/agent-host/src/b.test.ts', 'packages/agent-host/src/c.test.ts', 'packages/protocol/src/d.test.ts', 'packages/core/src/e.test.ts', 'tooling/launcher-serve.test.ts', 'tooling/key-pairing-vector.test.ts', 'tooling/os-layer.test.ts']
    const set = remoteNodeTests(all)
    // The packages the job lists, the launcher's tests and the vector's; not core, not the rest of tooling
    expect(set).toEqual(['packages/agent-host/src/a.test.ts', 'packages/agent-host/src/b.test.ts', 'packages/agent-host/src/c.test.ts', 'packages/protocol/src/d.test.ts', 'tooling/launcher-serve.test.ts', 'tooling/key-pairing-vector.test.ts'])
    const durations: Record<string, number> = { 'packages/agent-host/src/a.test.ts': 100, 'packages/agent-host/src/b.test.ts': 60, 'packages/agent-host/src/c.test.ts': 50, 'packages/protocol/src/d.test.ts': 40, 'tooling/launcher-serve.test.ts': 30, 'tooling/key-pairing-vector.test.ts': 20 }
    const [one = [], two = []] = balance(set, durations, 2, 0)
    expect([...one, ...two].sort()).toEqual([...set].sort())
    expect(one.filter((t) => two.includes(t))).toEqual([])
    const secs = (l: string[]) => l.reduce((n, t) => n + durations[t]!, 0)
    // 300 seconds of files, about 150 in each half (by count, 100 and 60 and 50 would sit in one)
    expect(Math.abs(secs(one) - secs(two))).toBeLessThanOrEqual(20)
  })
})
