import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { endHosts, exitsSoon, rpc, setup, startHost } from './host-process.test-helpers.js'

afterEach(endHosts)

const WAIT = { timeout: 30_000 * SLOW, interval: 50 }

it('a real host killed while a start is being set up leaves a worktree that the next host removes, with its branch', async () => {
  const s = setup()
  const repo = join(s.dir, 'repo')
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main', repo)
  git('-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init')
  const [hold, held] = [join(s.dir, 'hold'), join(s.dir, 'held')].map((f) => f.replaceAll('\\', '/'))
  writeFileSync(hold!, '')
  writeFileSync(join(s.dir, 'setup.cjs'), `const fs = require('node:fs'); fs.writeFileSync('${held!}', ''); setInterval(() => fs.existsSync('${hold!}') || process.exit(), 50)`)
  const before = new Store(s.db)
  before.projects.addProject({ id: randomUUID(), path: repo, name: 'repo', trusted: true })
  const project = before.projects.listProjects()[0]!.id
  before.projects.setWorktreeSetup(project, { copyFiles: [], command: `node "${join(s.dir, 'setup.cjs').replaceAll('\\', '/')}"` })
  before.close()
  const worktrees = join(s.dir, 'worktrees', project)
  const token = randomUUID()

  const killed = startHost(s, [], { CC_HOST_TOKEN: token })
  const port = await killed.ready
  rpc(port, token, 'agents.createSession', { projectId: project, cwd: repo, tool: 'claude', worktree: true }).catch(() => {})
  await vi.waitFor(() => expect(existsSync(held!)).toBe(true), WAIT)
  killed.p.kill('SIGKILL')
  await killed.exited
  rmSync(hold!)
  expect([readdirSync(worktrees).length, git('-C', repo, 'branch', '--list', 'centralu/*')]).toEqual([1, expect.stringContaining('centralu/')])

  const next = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN: token })
  await next.ready
  await vi.waitFor(() => expect([readdirSync(worktrees), git('-C', repo, 'branch', '--list', 'centralu/*')]).toEqual([[], '']), WAIT)
  next.p.stdin.end()
  expect(await exitsSoon(next)).toBe(0)
}, 90_000 * SLOW)
