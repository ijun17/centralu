import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

export const OS_MODULES = ['fs', 'fs/promises', 'child_process', 'os', 'path', 'net', 'http', 'https', 'dgram', 'worker_threads']

export const INSTALLED_OS_MODULES = ['node-pty', 'better-sqlite3', 'ws']

export const OS_PROCESS_USES = ['kill', 'cwd', 'chdir', 'execPath']

export const OS_NAMED_EXPORTS = { url: ['fileURLToPath', 'pathToFileURL'] }

export function osModule(specifier) {
  if (typeof specifier !== 'string') return null
  if (INSTALLED_OS_MODULES.includes(specifier)) return specifier
  const name = specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier
  return OS_MODULES.includes(name) ? name : null
}

export const OS_LAYER = [
  'packages/agent-host/src/os.ts',
  'packages/agent-host/src/os/real.ts',
  'packages/agent-host/src/os/exec.ts',
  'packages/agent-host/src/os/open-browser.ts',
  'packages/agent-host/src/os/ask-http.ts',
  'packages/agent-host/src/env-path.ts',
  'packages/agent-host/src/tool-launch.ts',
  'packages/agent-host/src/os/kill-tree.ts',
  'packages/agent-host/src/os/process-table.ts',
  'packages/agent-host/src/os/process-env.ts',
  'packages/agent-host/src/os/sqlite-worker.mjs',
  'packages/agent-host/src/os/worker-reads.ts',
  'packages/agent-host/src/terminal/terminal.ts',
  'packages/agent-host/src/adapters/claude/exe-link.ts',
  'packages/agent-host/src/adapters/antigravity/agent-files.ts',
  'packages/agent-host/src/projects/project-folder.ts',
  'tooling/e2e-lock.ts',
  'packaging/npm/centralu/bin/platform.mjs',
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

export const PLATFORM_MODULES = [
  ...OS_LAYER,
  'packaging/npm/centralu/bin/centralu.mjs',
  'packages/agent-host/src/links/tunnel.ts',
  'packages/agent-host/src/machines/remote-install.mjs',
]

const CHECKED = /^(packages\/[^/]+\/src\/.+|apps\/[^/]+\/src\/.+|packaging\/.+)\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
export const isChecked = (file) => CHECKED.test(file)

export const isRepoApp = (file) => file.startsWith('.centralu/apps/')

export const REPO_APP_DOORS = ['.centralu/apps/project-board/system.mjs']
export const REPO_APP_OS_MODULES = ['child_process']

export function repoAppDoor(file) {
  const app = /^\.centralu\/apps\/[^/]+\//.exec(file)?.[0]
  return (app && REPO_APP_DOORS.find((d) => d.startsWith(app))) ?? null
}

export const isTestFile = (file) => /\.test\.(ts|tsx|mts|mjs)$|test-helpers\.(ts|mts|mjs)$/.test(file)

const LAYER_FILES = new Set(OS_LAYER)

export function inOsLayer(file) {
  if (LAYER_FILES.has(file)) return true
  const test = /^(.*)\.(test|test-helpers)\.(ts|tsx|mts|mjs)$/.exec(file)
  return test !== null && ['ts', 'tsx', 'mts', 'mjs'].some((ext) => LAYER_FILES.has(`${test[1]}.${ext}`))
}

export const OS_ALLOWLIST = 'tooling/os-allowlist.txt'

export function readOsAllowlist(root = ROOT) {
  const text = readFileSync(`${root.replace(/[\\/]$/, '')}/${OS_ALLOWLIST}`, 'utf8')
  return parseOsAllowlist(text)
}

export function parseOsAllowlist(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
}

export function mayTouchOs(file, allowlist) {
  return !isChecked(file) || inOsLayer(file) || allowlist.has(file)
}

export const EVERY_OS_TESTS = [
  { file: 'tooling/os-layer.test.ts', why: 'tooling/os-tests.ts picks the tests on the Windows runner itself' },
  { file: 'tooling/launcher-node-floor.test.ts', why: 'starts the npm launcher as a process; its autostart differs per OS' },
  { file: 'tooling/vitest-stall-watch.test.ts', why: 'tests the watch that exists for stalled vitest workers on Windows CI (#368)' },
  ...['open-prs', 'reports', 'store-steps'].map((part) => ({
    file: `tooling/pre-pr-${part}.test.ts`,
    why: "runs pnpm pre-pr's git, worktrees and report readers on real temporary folders, whose paths Windows spells its own way",
  })),
]

export const REPO_ROOT = ROOT
