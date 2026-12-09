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
  // By its long path (tempRoot): on Windows git's own paths expand 8.3 short names (RUNNER~1)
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
  it('the launch fingerprint distinguishes auto from ask and changes from the previous sandbox policy', () => {
    const adapter = new CodexAdapter({ git: runGit })
    const fingerprints = (['ask', 'auto'] as const).map((permissionPreset) => {
      const fingerprint = adapter.launchSettingsFingerprint({
        cwd: worktree, permissionPreset, projectTrusted: true,
      })
      expect(JSON.parse(fingerprint)).toMatchObject({ v: 2 })
      expect(JSON.parse(fingerprint).sandbox).toBe(permissionPreset === 'auto' ? 'danger-full-access' : undefined)
      expect(fingerprint).not.toBe(JSON.stringify({
        v: 1, cwd: worktree, permission: permissionPreset, trusted: true, noSettings: false,
      }))
      return fingerprint
    })
    expect(fingerprints[0]).not.toBe(fingerprints[1])
  })

  for (const preset of ['ask', 'auto'] as const) {
    for (const resume of [false, true]) {
      it(`${preset} ${resume ? 'resume' : 'start'}: applies the preset's sandbox and approval policy`, async () => {
        const h = await new CodexAdapter({ git: runGit }).createSession({
          sessionId: 's1', cwd: worktree, permissionPreset: preset, projectTrusted: true,
          ...(resume ? { resumeExternalId: 'thread-582' } : {}),
        }, () => {})
        const params = state.requests.find((r) => r.method === (resume ? 'thread/resume' : 'thread/start'))!.params!
        expect(params.config).toMatchObject({ 'sandbox_workspace_write.writable_roots': [join(main, '.git')] })
        // Whether the sandbox reaches the network is the person's own Codex setting: Centralu sets nothing there (owner 12-06)
        expect(params.config).not.toHaveProperty('sandbox_workspace_write.network_access')
        expect(params.approvalPolicy).toBe(preset === 'auto' ? 'never' : undefined)
        expect(params.sandbox).toBe(preset === 'auto' ? 'danger-full-access' : undefined)
        await h.dispose()
      })
    }
  }

  it('resolves a worktree reached through a symlink, including a cwd below its root', async () => {
    mkdirSync(join(worktree, 'package'))
    linkDir(worktree, join(root, 'alias'))
    const h = await new CodexAdapter({ git: runGit }).createSession({ sessionId: 's1', cwd: join(root, 'alias', 'package'), permissionPreset: 'auto' }, () => {})
    expect(state.requests.find((r) => r.method === 'thread/start')!.params!.config).toMatchObject({
      'sandbox_workspace_write.writable_roots': [join(main, '.git')],
    })
    await h.dispose()
  })

  it('adds the common git dir without discarding or duplicating the person\'s extra writable roots', async () => {
    state.config = { sandbox_workspace_write: { writable_roots: [root, join(main, '.git')] } }
    const h = await new CodexAdapter({ git: runGit }).createSession({ sessionId: 's1', cwd: worktree, permissionPreset: 'ask', projectTrusted: true }, () => {})
    expect(state.requests.find((r) => r.method === 'thread/start')!.params!.config).toMatchObject({
      'sandbox_workspace_write.writable_roots': [join(main, '.git'), root],
    })
    expect(state.requests.find((r) => r.method === 'config/read')!.params).toEqual({ cwd: worktree })
    await h.dispose()
  })

  for (const cwdKind of ['main', 'non-git'] as const) {
    it(`${cwdKind}: adds no git writable root`, async () => {
      const h = await new CodexAdapter({ git: runGit }).createSession({ sessionId: 's1', cwd: cwdKind === 'main' ? main : root, permissionPreset: 'ask' }, () => {})
      expect(state.requests.find((r) => r.method === 'thread/start')!.params!.config).not.toHaveProperty('sandbox_workspace_write.writable_roots')
      await h.dispose()
    })
  }

  for (const resume of [false, true]) {
    for (const preset of ['ask', 'auto'] as const) {
      it(`${preset} ${resume ? 'resume' : 'start'}: full access is the person's own setting under ask`, async () => {
        state.config = { sandbox_mode: 'danger-full-access' }
        state.sandbox = { type: 'dangerFullAccess' }
        const h = await new CodexAdapter({ git: runGit }).createSession({
          sessionId: 's1', cwd: worktree, permissionPreset: preset, projectTrusted: true,
          ...(resume ? { resumeExternalId: 'thread-582' } : {}),
        }, () => {})
        const params = state.requests.find((r) => r.method === (resume ? 'thread/resume' : 'thread/start'))!.params!
        expect(params.sandbox).toBe(preset === 'ask' ? undefined : 'danger-full-access')
        await h.dispose()
      })
    }
  }

  it('a changed preset takes effect when the same session resumes its next thread', async () => {
    const adapter = new CodexAdapter({ git: runGit })
    for (const preset of ['ask', 'auto', 'ask'] as const) {
      state.requests.length = 0
      const h = await adapter.createSession({
        sessionId: 's1', cwd: worktree, permissionPreset: preset,
        resumeExternalId: 'thread-582',
      }, () => {})
      const params = state.requests.find((r) => r.method === 'thread/resume')!.params!
      expect(params.sandbox).toBe(preset === 'auto' ? 'danger-full-access' : undefined)
      await h.dispose()
    }
  })
})
