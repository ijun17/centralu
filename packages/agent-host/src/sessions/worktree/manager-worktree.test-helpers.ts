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

export function useWorktreeWorld(): void {
  useWarmProcessTable()
  beforeEach(() => {
    ;({ store, adapter, events, rpc } = managerWorld())
  })
}

export function useWorktreeRepo(): void {
  beforeAll(() => {
    template = mkdtempSync(join(tmpdir(), 'cc-mgr-wt-template-'))
    execFileSync('git', ['init', '-q', '-b', 'main', template], { cwd: template })
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: template })
    writeFileSync(join(template, 'a.txt'), 'hello\n')
    execFileSync('git', ['add', '.'], { cwd: template })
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
    wtMgr.merges.prLookup = async () => null
    wtRpc = createRpcHandler(wtMgr, adapters)
    project = (await wtRpc('projects.add', { path: repo })) as { id: string; path: string }
    await wtRpc('projects.setTrusted', { projectId: project.id, trusted: true })
  })
}

export const create = (worktree: boolean) =>
  wtRpc('agents.createSession', { projectId: project.id, cwd: repo, tool: 'claude', worktree }) as Promise<SessionInfo>
