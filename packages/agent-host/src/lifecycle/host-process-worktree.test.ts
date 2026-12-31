import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { fixtureGit } from '../temp-dir.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { endHosts, exitsSoon, rpc, setup, startHost } from './host-process.test-helpers.js'

afterEach(endHosts)

const { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } = realOs().files
const { join } = realOs().paths.path

const WAIT = { timeout: 30_000 * SLOW, interval: 50 }

it('a real host of the app looks for leftover worktrees once the first screen has its lists, and without a window all the same (#3188)', async () => {
  const s = setup()
  mkdirSync(join(s.dir, 'worktrees', 'p-gone', randomUUID()), { recursive: true })
  const token = randomUUID()
  const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN: token, CC_STARTED_BY: 'app' })
  const port = await host.ready
  await Promise.all(['sessions.list', 'grid.get', 'agents.known', 'prefs.get', 'miniapps.list', 'themes.list', 'machines.list', 'workspace.load'].map((method) => rpc(port, token, method, {})))
  expect(s.log()).not.toContain('[worktree] kept')
  await rpc(port, token, 'projects.list', { withoutGit: true })
  await vi.waitFor(() => expect(s.log()).toContain('[worktree] kept 1 folder(s)'), WAIT)
  const at = ['[agent-host] start took ', "[agent-host] the first screen's lists: asked ", '[worktree] kept 1 folder(s)'].map((line) => s.log().indexOf(line))
  expect(at[0]).toBeGreaterThan(-1)
  expect(at).toEqual([...at].sort((a, b) => a - b))
  host.p.stdin.end()
  expect(await exitsSoon(host)).toBe(0)

  const sweeps = () => s.log().split('[worktree] kept 1 folder(s)').length - 1
  const alone = startHost(s, ['--watch-parent'], { CC_STARTED_BY: 'app' })
  await alone.ready
  await vi.waitFor(() => expect(sweeps()).toBe(2), WAIT)
  expect(s.log()).toMatch(/the first screen's lists did not all come within 3000 ms; left: sessions\.list, .*, projects\.list/)
  alone.p.stdin.end()
  expect(await exitsSoon(alone)).toBe(0)
}, 60_000 * SLOW)

it('a window that comes back to a new host, and so asks for the projects with git, is answered without waiting for a first screen (#3188)', async () => {
  const s = setup()
  const token = randomUUID()
  const host = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN: token, CC_STARTED_BY: 'app' })
  const port = await host.ready
  await rpc(port, token, 'projects.list', {})
  expect(s.log()).not.toContain("the first screen's lists")
  host.p.stdin.end()
  expect(await exitsSoon(host)).toBe(0)
}, 60_000 * SLOW)

it('a real host killed while a start is being set up leaves a worktree that the next host removes, with its branch', async () => {
  const s = setup()
  const repo = join(s.dir, 'repo')
  const git = (...args: string[]) => fixtureGit(repo, args).trim()
  fixtureGit(s.dir, ['init', '-q', '-b', 'main', repo])
  git('commit', '-q', '--allow-empty', '-m', 'init')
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
  expect([readdirSync(worktrees).length, git('branch', '--list', 'centralu/*')]).toEqual([1, expect.stringContaining('centralu/')])

  const next = startHost(s, ['--watch-parent'], { CC_HOST_TOKEN: token })
  await next.ready
  await vi.waitFor(() => expect([readdirSync(worktrees), git('branch', '--list', 'centralu/*')]).toEqual([[], '']), WAIT)
  next.p.stdin.end()
  expect(await exitsSoon(next)).toBe(0)
}, 90_000 * SLOW)
