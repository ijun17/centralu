import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fixtureGit, removeTree, tempRoot } from '../../temp-dir.test-helpers.js'
import { linkDir } from '../../link.test-helpers.js'
import { runGit } from '../../dev-services/git-exec.js'

const state = vi.hoisted(() => ({
  requests: [] as { method: string; params?: Record<string, unknown> }[],
  sandbox: undefined as Record<string, unknown> | undefined,
  config: {} as Record<string, unknown>,
}))
vi.mock('./client.js', () => ({
  CodexClient: class {
    async request(method: string, params?: Record<string, unknown>) {
      state.requests.push({ method, params })
      if (method === 'config/read') return { config: state.config }
      if (method === 'thread/start' || method === 'thread/resume') {
        return { thread: { id: 'thread-582' }, sandbox: state.sandbox }
      }
      return {}
    }
    notify() {}
    async dispose() {}
  },
}))
const { CodexAdapter } = await import('./index.js')

let root: string
let main: string
let worktree: string
const git = (cwd: string, ...args: string[]) => fixtureGit(cwd, args)
beforeEach(() => {
  state.requests.length = 0
  state.sandbox = undefined
  state.config = {}
  root = tempRoot('cc-codex-sandbox-')
  main = join(root, 'main')
  worktree = join(root, 'child')
  mkdirSync(main)
  git(main, 'init', '-q')
  git(main, 'commit', '--allow-empty', '-qm', 'initial')
  git(main, 'worktree', 'add', '-qb', 'child', worktree)
})
afterEach(() => removeTree(root))

describe('Codex worktree sandbox (#582)', () => {
  it('the launch fingerprint changes from the one of a process that asked, so that one is restarted', () => {
    const fingerprint = new CodexAdapter({ git: runGit }).launchSettingsFingerprint({ cwd: worktree, projectTrusted: true })
    expect(fingerprint).not.toContain('permission')
  })

  for (const resume of [false, true]) {
    it(`${resume ? 'resume' : 'start'}: works without asking and with full access, whatever sandbox the person set`, async () => {
      state.config = { sandbox_mode: 'read-only' }
      const h = await new CodexAdapter({ git: runGit }).createSession({
        sessionId: 's1', cwd: worktree, projectTrusted: true,
        ...(resume ? { resumeExternalId: 'thread-582' } : {}),
      }, () => {})
      const params = state.requests.find((r) => r.method === (resume ? 'thread/resume' : 'thread/start'))!.params!
      expect(params).toMatchObject({ approvalPolicy: 'never', sandbox: 'danger-full-access', config: { 'sandbox_workspace_write.writable_roots': [join(main, '.git')] } })
      expect(params.config).not.toHaveProperty('sandbox_workspace_write.network_access')
      await h.dispose()
    })
  }

  it('resolves a worktree reached through a symlink, including a cwd below its root', async () => {
    mkdirSync(join(worktree, 'package'))
    linkDir(worktree, join(root, 'alias'))
    const h = await new CodexAdapter({ git: runGit }).createSession({ sessionId: 's1', cwd: join(root, 'alias', 'package') }, () => {})
    expect(state.requests.find((r) => r.method === 'thread/start')!.params!.config).toMatchObject({
      'sandbox_workspace_write.writable_roots': [join(main, '.git')],
    })
    await h.dispose()
  })

  it('adds the common git dir without discarding or duplicating the person\'s extra writable roots', async () => {
    state.config = { sandbox_workspace_write: { writable_roots: [root, join(main, '.git')] } }
    const h = await new CodexAdapter({ git: runGit }).createSession({ sessionId: 's1', cwd: worktree, projectTrusted: true }, () => {})
    expect(state.requests.find((r) => r.method === 'thread/start')!.params!.config).toMatchObject({
      'sandbox_workspace_write.writable_roots': [join(main, '.git'), root],
    })
    expect(state.requests.find((r) => r.method === 'config/read')!.params).toEqual({ cwd: worktree })
    await h.dispose()
  })

  for (const cwdKind of ['main', 'non-git'] as const) {
    it(`${cwdKind}: adds no git writable root`, async () => {
      const h = await new CodexAdapter({ git: runGit }).createSession({ sessionId: 's1', cwd: cwdKind === 'main' ? main : root }, () => {})
      expect(state.requests.find((r) => r.method === 'thread/start')!.params!.config).not.toHaveProperty('sandbox_workspace_write.writable_roots')
      await h.dispose()
    })
  }
})
