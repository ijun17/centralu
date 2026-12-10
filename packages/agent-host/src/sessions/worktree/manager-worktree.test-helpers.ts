/**
 * The world of the worktree session tests (`useWorktreeWorld`): the host through RPC with an in-memory adapter
 * (manager.test-helpers.ts), and a git repository copied for each test from one made once, the project on it trusted.
 * What manager-worktree-create.test.ts, manager-worktree-provision.test.ts and manager-worktree-purge.test.ts share.
 */
import { afterAll, beforeAll, beforeEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../../adapters/contract.js'
import { Store } from '../../dev-services/store.js'
import { testHost, type TestHost } from '../../test-host.js'
import { createRpcHandler } from '../../rpc.js'
/** The handler a test that starts a host of its own builds, as the world's is built */
export { createRpcHandler }
import { FakeAdapter, managerWorld } from '../manager.test-helpers.js'
import { trustedProject } from '../trusted-project.test-helpers.js'
import { removeTree } from '../../temp-dir.test-helpers.js'
import { useWarmProcessTable } from '../../os/process-table.test-helpers.js'

export let store: Store
export let adapter: FakeAdapter
export let events: NormalizedEvent[]
export let rpc: ReturnType<typeof createRpcHandler>
export let root = ''
export let repo = ''
export let wtRoot = ''
export let wtMgr: TestHost
export let wtRpc: ReturnType<typeof createRpcHandler>
export let project: { id: string; path: string }
export let template = ''

export const addProject = () => trustedProject(rpc, tmpdir())

/** The host each test of the file starts from, made before each test */
export function useWorktreeWorld(): void {
  // Its stops read the process table on Windows, as a host's do: with the host's warm reader (#2178)
  useWarmProcessTable()
  beforeEach(() => {
    ;({ store, adapter, events, rpc } = managerWorld())
  })
}

/** The repository and the trusted project on it, made for each test of the describe block that calls this */
export function useWorktreeRepo(): void {
  // The repository every test starts from, made once and copied: a `git init` and a commit per test were most of the setup
  beforeAll(() => {
    template = mkdtempSync(join(tmpdir(), 'cc-mgr-wt-template-'))
    execFileSync('git', ['init', '-q', '-b', 'main', template], { cwd: template })
    // Byte-level recovery assertions use a deterministic Git policy, independent of the runner's global config.
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: template })
    writeFileSync(join(template, 'a.txt'), 'hello\n')
    execFileSync('git', ['add', '.'], { cwd: template })
    // No detached `git maintenance run --auto` after the commit (#368): see the cleanup section
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', 'commit', '-qm', 'init'], { cwd: template })
  })
  afterAll(() => removeTree(template))

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-mgr-wt-'))
    repo = join(root, 'repo')
    wtRoot = join(root, 'worktrees')
    cpSync(template, repo, { recursive: true })

    const adapters = new Map<ToolName, AgentAdapter>([['claude', adapter]])
    wtMgr = testHost(store, adapters, (e) => events.push(e), undefined, { worktreeRoot: wtRoot })
    // Default to "unknown" — calling the real gh would make the test depend on whether gh is installed on
    // this machine (#76 stage 3).
    wtMgr.merges.prLookup = async () => null
    wtRpc = createRpcHandler(wtMgr, adapters)
    project = (await wtRpc('projects.add', { path: repo })) as { id: string; path: string }
    // A worktree is only made in a trusted project (#407)
    await wtRpc('projects.setTrusted', { projectId: project.id, trusted: true })
  })
}

export const create = (worktree: boolean) =>
  wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree }) as Promise<SessionInfo>
