/**
 * The OS layer: where the shipped code may touch the operating system (#1599, docs/plans/os-layer.md).
 *
 * This module is the one definition of "touches the OS". Two things read it:
 * - the lint rule `local/os-imports` (tooling/eslint-platform-checks.js), which refuses an import of an OS module in
 *   the checked code outside the layer and the files still on the allowlist;
 * - the test selection (tooling/os-tests.ts), which picks the tests the Windows job runs: those that reach the layer,
 *   an allowlisted file or any other module that touches the OS. Everything else runs on Linux only.
 *
 * Plain JavaScript, so that eslint.config.js can import it as it is.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * The Node modules whose behaviour depends on the OS: files, paths, processes and shells, the OS itself, and sockets
 * and the servers on them (an address in use, a port held after close or reserved, named pipes). Each is also refused in its `node:` form and, for fs, its
 * promise form. `node:path`'s `posix` and `win32` halves are the same on every OS, so `path/posix` and `path/win32`
 * are not here.
 */
export const OS_MODULES = ['fs', 'fs/promises', 'child_process', 'os', 'path', 'net', 'http', 'https', 'dgram', 'worker_threads']

/**
 * The installed modules that reach the OS: the terminal's pseudo console (ConPTY on Windows), SQLite's files and
 * locks, and WebSocket servers and clients on real sockets. Named as imported, never with `node:`.
 */
export const INSTALLED_OS_MODULES = ['node-pty', 'better-sqlite3', 'ws']

/**
 * What `process` gives of the OS without an import: ending a process by its id (a signal, or `TerminateProcess`), the
 * working folder, the running program's path, and `process.env.PATH` (`Path` on Windows, read whatever its case).
 * Other reads of `process` (`argv`, `env` in general, `exitCode`) are the same on every OS.
 */
export const OS_PROCESS_USES = ['kill', 'cwd', 'chdir', 'execPath']

/** The named exports of a module that is otherwise not the OS's: `file:` URLs and paths convert by the OS's rules */
export const OS_NAMED_EXPORTS = { url: ['fileURLToPath', 'pathToFileURL'] }

/** The OS module an import specifier names (`node:fs/promises` → `fs/promises`, `node-pty`), or null */
export function osModule(specifier) {
  if (typeof specifier !== 'string') return null
  if (INSTALLED_OS_MODULES.includes(specifier)) return specifier
  const name = specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier
  return OS_MODULES.includes(name) ? name : null
}

/**
 * The OS layer: the modules that carry each OS's semantics, so that a caller cannot tell which OS it is on. These
 * are also the modules that may ask which OS this is (`PLATFORM_MODULES` below, docs/architecture.md §2). A new
 * entry is a new subject, not a place to park a file: a file that touches the OS and is not yet behind the layer goes
 * on the allowlist, which only shrinks.
 */
export const OS_LAYER = [
  // The host's questions named for what differs: `ps`, clonefile, locked programs, path rules, install paths
  'packages/agent-host/src/os.ts',
  // The `Os` the host is given, on the machine itself (os/port.ts; its rules are os/rules.ts, pure, and the in-memory
  // one os/memory.ts, which touches nothing)
  'packages/agent-host/src/os/real.ts',
  // A probe with a time limit, run through the layer's `processes.run` so that its whole tree ends with it (os/exec.ts)
  'packages/agent-host/src/os/exec.ts',
  // Finding a tool on PATH (PATHEXT, npm shims) and starting it (`.cmd` shims, absolute paths)
  'packages/agent-host/src/env-path.ts',
  'packages/agent-host/src/tool-launch.ts',
  // Ending a process tree: groups and signals, or taskkill and parent links from the Windows process table (its warm reader)
  'packages/agent-host/src/os/kill-tree.ts',
  'packages/agent-host/src/os/process-table.ts',
  // One variable of another process's environment, and only that one: the leftover finder's owner mark (#1898)
  'packages/agent-host/src/os/process-env.ts',
  // The terminal's and the Run button's shell
  'packages/agent-host/src/dev-services/terminal.ts',
  // How Claude Code is started on Windows (#353)
  'packages/agent-host/src/adapters/claude/exe-link.ts',
  // A program Centralu installs and runs from its own folder (#59, Google's Antigravity agent): which build this machine
  // takes, its download and unpack with each OS's file modes, the one rename that puts it in place, the sign-in's BROWSER
  // helper where the OS can run one, and the person's browser
  'packages/agent-host/src/adapters/antigravity/agent-files.ts',
  // A new project's folder (#515): the Desktop (Windows' known folder, XDG, ~/Desktop) and each OS's path rules
  'packages/agent-host/src/projects/project-folder.ts',
  // The e2e lock (#1632): when another process started, and whether it is still the one that took the lock
  'tooling/e2e-lock.ts',
  // The npm launcher's platform layer
  'packaging/npm/centralu/bin/platform.mjs',
  // serve.mjs and the modules it is split into
  'packaging/npm/centralu/bin/serve-autostart.mjs',
  'packaging/npm/centralu/bin/serve-detach.mjs',
  'packaging/npm/centralu/bin/serve-files.mjs',
  'packaging/npm/centralu/bin/serve-handover.mjs',
  'packaging/npm/centralu/bin/serve-host.mjs',
  'packaging/npm/centralu/bin/serve-install.mjs',
  'packaging/npm/centralu/bin/serve-run.mjs',
  'packaging/npm/centralu/bin/serve-switch.mjs',
  'packaging/npm/centralu/bin/serve-window.mjs',
  'packaging/npm/centralu/bin/serve-windows.mjs',
]

/**
 * The modules that may ask which OS this is (`local/platform-checks`): the layer, and two places that are not the layer.
 * What in them touches the OS is on the allowlist.
 */
export const PLATFORM_MODULES = [
  ...OS_LAYER,
  // The npm launcher's entry: installing and opening the app is a different job on each OS, and its checks name the OS
  // that job is for
  'packaging/npm/centralu/bin/centralu.mjs',
  // The links and the machines' installs and updates mostly compare a linked machine's platform ('win32-x64'), read from
  // that machine: data, not this host's OS. This host's own are `tunnel.ts`'s code page and the fake host the links tests write as a program
  'packages/agent-host/src/links/**',
  'packages/agent-host/src/machines/autostart.ts',
  'packages/agent-host/src/machines/autostart.test.ts',
  'packages/agent-host/src/machines/dev-build.ts',
  'packages/agent-host/src/machines/dev-build.test.ts',
  'packages/agent-host/src/machines/hub-auto.ts',
  'packages/agent-host/src/machines/hub-auto.test.ts',
  'packages/agent-host/src/machines/install.ts',
  'packages/agent-host/src/machines/install.test.ts',
  'packages/agent-host/src/machines/remote-dev.ts',
  'packages/agent-host/src/machines/remote-dev.test.ts',
  'packages/agent-host/src/machines/ssh-config.ts',
  'packages/agent-host/src/machines/ssh-config.test.ts',
  'packages/agent-host/src/machines/update.ts',
  'packages/agent-host/src/machines/update.test.ts',
  'packages/agent-host/src/machines/linked-machine-life.ts',
  'packages/agent-host/src/machines/linked-machine-ops.ts',
  'packages/agent-host/src/machines/links-registry.ts',
  'packages/agent-host/src/machines/remote-install.mjs',
]

/**
 * The checked code: what ships (the packages, the apps, the npm launcher) and its tests, as for
 * `local/platform-checks`. Build and release scripts, tooling and e2e are about the repository and one platform's
 * artifacts, and are not checked.
 */
const CHECKED = /^(packages\/[^/]+\/src\/.+|apps\/[^/]+\/src\/.+|packaging\/.+)\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
export const isChecked = (file) => CHECKED.test(file)

/**
 * The repository's own apps (`.centralu/apps/`, docs/apps/README.md): not held to the rule (an app is plain Node with no
 * installs), but they run on the person's machine, on any OS, so a test that reaches their OS use runs everywhere.
 */
export const isRepoApp = (file) => file.startsWith('.centralu/apps/')

/**
 * An app of the repository starts programs only through its own door (the review of #1627): one module per app imports
 * `REPO_APP_OS_MODULES`, so a test can answer every program the app starts in the app's process (the board's
 * `system.mjs`, `PROJECT_BOARD_FAKE_PROGRAMS`). `local/os-imports` holds the rest of each app to it. An app is plain
 * Node with no installs and reads its own files directly, so its other OS modules are not held to a door.
 */
export const REPO_APP_DOORS = ['.centralu/apps/project-board/system.mjs']
export const REPO_APP_OS_MODULES = ['child_process']

/** The door of the app `file` is in, or null when that app has none */
export function repoAppDoor(file) {
  const app = /^\.centralu\/apps\/[^/]+\//.exec(file)?.[0]
  return (app && REPO_APP_DOORS.find((d) => d.startsWith(app))) ?? null
}

/** A test, or a test's helper module */
export const isTestFile = (file) => /\.test\.(ts|tsx|mts|mjs)$|test-helpers\.(ts|mts|mjs)$/.test(file)

const LAYER_FILES = new Set(OS_LAYER)

/**
 * In the OS layer: one of its modules, or its test or test helper beside it, named for it exactly
 * (`kill-tree.test.ts` for `kill-tree.ts`). Any other name is not, `os.anything.test.ts` included: a test the name
 * would let in by its prefix goes on the allowlist like any other.
 */
export function inOsLayer(file) {
  if (LAYER_FILES.has(file)) return true
  const test = /^(.*)\.(test|test-helpers)\.(ts|tsx|mts|mjs)$/.exec(file)
  return test !== null && ['ts', 'tsx', 'mts', 'mjs'].some((ext) => LAYER_FILES.has(`${test[1]}.${ext}`))
}

/** The checked files that touch the OS outside the layer today, one path per line. It may only shrink. */
export const OS_ALLOWLIST = 'tooling/os-allowlist.txt'

/** The allowlist's paths, read from `root` */
export function readOsAllowlist(root = ROOT) {
  const text = readFileSync(`${root.replace(/[\\/]$/, '')}/${OS_ALLOWLIST}`, 'utf8')
  return parseOsAllowlist(text)
}

/** Lines that are not empty or a `#` comment, in order */
export function parseOsAllowlist(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
}

/** May `file` (a repository path with `/`) import an OS module? */
export function mayTouchOs(file, allowlist) {
  return !isChecked(file) || inOsLayer(file) || allowlist.has(file)
}

/**
 * Tests that run on every OS whatever they import: integration tests whose OS dependence is not in their imports
 * (a process started by path, for instance). Each with its reason; keep it short, the rule picks the rest.
 */
export const EVERY_OS_TESTS = [
  // The selection itself runs on the Windows runner (build.yml), so its own test runs there too
  { file: 'tooling/os-layer.test.ts', why: 'tooling/os-tests.ts picks the tests on the Windows runner itself' },
  // Starts `centralu.mjs serve` by path (its autostart, the host entry), which its imports do not show
  { file: 'tooling/launcher-node-floor.test.ts', why: 'starts the npm launcher as a process; its autostart differs per OS' },
  // The worker-stall watch exists for Windows CI's stalled workers (#368)
  { file: 'tooling/vitest-stall-watch.test.ts', why: 'tests the watch that exists for stalled vitest workers on Windows CI (#368)' },
  // pnpm pre-pr's tests reach the OS through scripts/, which the rule does not count; pre-pr.test.ts asks the OS itself
  ...['open-prs', 'reports', 'store-steps'].map((part) => ({
    file: `tooling/pre-pr-${part}.test.ts`,
    why: "runs pnpm pre-pr's git, worktrees and report readers on real temporary folders, whose paths Windows spells its own way",
  })),
]

export const REPO_ROOT = ROOT
